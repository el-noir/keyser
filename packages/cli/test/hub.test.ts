// The hub's own rules, with stand-in conversations: who is told what, and what a late screen sees.
import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HubEvent } from "@agent-harness/protocol/hub.ts";
import type { ChatEvent, ChatState } from "@agent-harness/protocol/messages.ts";
import { Hub, type FromHub } from "../src/serve/hub.ts";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "keyser-hub-")));

function setup() {
  const programs: { args: string[]; say: (event: ChatEvent) => void; calls: [string, unknown][]; ended: boolean }[] = [];
  const hub = new Hub((args, _, onEvent) => {
    const program = { args, say: onEvent, calls: [] as [string, unknown][], ended: false };
    programs.push(program);
    return { call: async (method, params) => void program.calls.push([method, params]), end: async () => void (program.ended = true) };
  });
  const screen = () => {
    const got: FromHub[] = [];
    const s = hub.connect((m) => got.push(m));
    let id = 0;
    return {
      got,
      events: () => got.flatMap((m): HubEvent[] => ("event" in m ? [m.event] : [])),
      chat: () => got.flatMap((m) => ("event" in m && m.event.type === "chat" ? [m.event.event] : [])),
      async call<T>(method: string, params?: unknown): Promise<T> {
        const mine = ++id;
        await s.request({ id: mine, method, params });
        const reply = got.find((m) => "id" in m && m.id === mine)!;
        if ("error" in reply) throw new Error(reply.error);
        return (reply as { result: T }).result;
      },
      leave: s.leave,
    };
  };
  return { hub, programs, screen };
}
const state = (id: string, title = "") => ({ id, title }) as ChatState;

test("work goes on with no screen watching, and a screen that comes later sees all of it", async () => {
  const { hub, programs, screen } = setup();
  const desktop = screen();
  const chat = await desktop.call<string>("open", { folder });
  const program = programs[0]!;
  expect(program.args).toEqual(["--cwd", folder]);
  program.say({ type: "ready", state: state("s1"), items: [] });
  await desktop.call("call", { chat, method: "send", params: { text: "build it" } });
  expect(program.calls).toEqual([["send", { text: "build it" }]]);
  program.say({ type: "item", item: { kind: "user", text: "build it" } });
  program.say({ type: "state", state: state("s1", "build it") });
  program.say({ type: "working", since: 7 });
  desktop.leave();

  program.say({ type: "delta", text: "Half an " });
  program.say({ type: "delta", text: "answer" });
  program.say({ type: "ask", ask: { id: 1, kind: "command", title: "Run this command?", body: "npm test\nmore", plain: [], why: "", canStopAsking: false, options: [] } });
  expect(program.ended).toBe(false);
  expect(hub.live()).toEqual([{ chat, folder, session: "s1", title: "build it", since: 7, watchers: 0, ask: { kind: "command", title: "Run this command?", body: "npm test" } }]);

  const phone = screen();
  expect(await phone.call("live")).toHaveLength(1);
  await phone.call("attach", { chat });
  expect(phone.chat().map((e) => e.type)).toEqual(["ready", "working", "ask"]);
  expect(phone.chat()[0]).toMatchObject({ items: [{ kind: "user", text: "build it" }, { kind: "text", text: "Half an answer" }] });
  // The question can be answered from there, and what follows arrives as it happens.
  await phone.call("call", { chat, method: "answer", params: { id: 1, answer: { choice: "yes" } } });
  expect(program.calls.at(-1)).toEqual(["answer", { id: 1, answer: { choice: "yes" } }]);
  program.say({ type: "asked", id: 1 });
  program.say({ type: "idle", status: "done" });
  expect(phone.chat().map((e) => e.type).slice(3)).toEqual(["asked", "idle"]);
  expect(phone.events().findLast((e) => e.type === "live")).toMatchObject({ chats: [{ since: null, watchers: 1 }] });
  expect(hub.live()[0]!.ask).toBeUndefined();
});

test("two screens that open the same saved conversation share one program", async () => {
  const { programs, screen } = setup();
  const [a, b] = [screen(), screen()];
  const first = await a.call<string>("open", { folder, session: "s9", browserPanel: true });
  programs[0]!.say({ type: "ready", state: state("s9"), items: [{ kind: "user", text: "earlier" }] });
  expect(await b.call<string>("open", { folder, session: "s9" })).toBe(first);
  expect(programs).toHaveLength(1);
  expect(programs[0]!.args).toEqual(["--cwd", folder, "--session", "s9", "--browser-panel"]);
  expect(b.chat()).toEqual([{ type: "ready", state: state("s9"), items: [{ kind: "user", text: "earlier" }] }]);
  // Only screens that watch a conversation hear what happens in it.
  const other = await b.call<string>("open", { folder });
  programs[1]!.say({ type: "ready", state: state("s10"), items: [] });
  expect(a.chat()).toHaveLength(1);
  await b.call("detach", { chat: first });
  programs[0]!.say({ type: "delta", text: "x" });
  expect(b.chat().filter((e) => e.type === "delta")).toHaveLength(0);
  expect(a.chat().filter((e) => e.type === "delta")).toHaveLength(1);

  await a.call("close", { chat: first });
  expect(programs[0]!.ended).toBe(true);
  expect((await a.call<unknown[]>("live")).length).toBe(1);
  expect(await a.call("call", { chat: first, method: "stop" }).catch((e: Error) => e.message)).toBe("This conversation is closed.");
  expect(await a.call("open", { folder: join(folder, "missing") }).catch((e: Error) => e.message)).toContain("is not there");
  expect(await a.call("open", { folder, session: "../x" }).catch((e: Error) => e.message)).toContain("cannot be opened");
  expect(await a.call("nonsense").catch((e: Error) => e.message)).toContain("does not know");
  expect(other).not.toBe(first);
});
