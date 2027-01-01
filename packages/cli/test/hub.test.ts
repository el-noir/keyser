// The hub's own rules, with stand-in conversations: who is told what, and what a late screen sees.
import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HubEvent } from "@agent-harness/protocol/hub.ts";
import type { ChatEvent, ChatState } from "@agent-harness/protocol/messages.ts";
import { Hub, LIMITS, type FromHub } from "../src/serve/hub.ts";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "keyser-hub-")));

function setup() {
  interface Fake {
    args: string[];
    say: (event: ChatEvent) => void;
    /** It stops by itself. */
    dies: (why: string) => void;
    quiet: (ms: number) => void;
    calls: [string, unknown][];
    open: string[];
    ended: boolean;
    killed: string;
    /** Answers nothing from here on. */
    hangs: boolean;
    /** How long it takes to save when it is asked to end. */
    saving: Promise<void>;
  }
  const programs: Fake[] = [];
  const disk = { missing: false };
  const hub = new Hub((args, _, hears) => {
    if (disk.missing) throw new Error("Keyser's own program is not where it was.");
    const program: Fake = { args, say: hears.event, dies: hears.stopped, quiet: hears.quiet, calls: [], open: [], ended: false, killed: "", hangs: false, saving: Promise.resolve() };
    programs.push(program);
    return {
      call: async (method, params) => {
        program.calls.push([method, params]);
        if (program.hangs) await new Promise(() => {});
      },
      busy: () => {},
      open: () => program.open,
      end: () => {
        program.ended = true;
        return program.saving;
      },
      kill: (why) => {
        program.killed = why;
        hears.stopped(why);
      },
    };
  }, { ...LIMITS, stop: 30, stopped: 60 });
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
  return { hub, programs, screen, disk };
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

const until = async (what: string, look: () => unknown) => {
  for (let i = 0; i < 200; i++) {
    if (look()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Never saw ${what}`);
};

test("a program that stops in the middle of the work is started again from what was saved, and the other chats hear nothing", async () => {
  const { hub, programs, screen } = setup();
  const [a, b] = [screen(), screen()];
  const chat = await a.call<string>("open", { folder });
  await b.call("open", { folder });
  programs[0]!.say({ type: "ready", state: { ...state("s1", "build it"), mode: "auto-edit" }, items: [] });
  programs[1]!.say({ type: "ready", state: state("s2"), items: [] });
  // Changed in this chat alone. Another chat may have saved another choice since.
  programs[0]!.say({ type: "state", state: { ...state("s1", "build it"), mode: "ask" } });
  programs[0]!.say({ type: "item", item: { kind: "user", text: "build it" } });
  programs[0]!.say({ type: "working", since: 7 });
  programs[0]!.say({ type: "ask", ask: { id: 1, kind: "command", title: "Run this command?", body: "x", plain: [], why: "", canStopAsking: false, options: [] } });
  const others = b.chat().length;
  programs[0]!.dies("The Keyser engine stopped.");
  expect(programs).toHaveLength(3);
  expect(programs[2]!.args).toEqual(["--cwd", folder, "--session", "s1", "--approvals", "ask"]);
  programs[2]!.say({ type: "ready", state: state("s1", "build it"), items: [{ kind: "user", text: "build it" }] });
  expect(a.chat().slice(-2)).toEqual([
    { type: "ready", state: state("s1", "build it"), items: [{ kind: "user", text: "build it" }] },
    { type: "item", item: { kind: "note", tone: "warning", text: "The work was cut off. The Keyser engine stopped. Keyser started it again, and everything up to then is kept." } },
  ]);
  // The first thing said about it afterwards already tells work that was cut off from work that ended.
  const said = a.events().flatMap((e) => (e.type === "live" ? [e.chats.find((c) => c.chat === chat)!] : []));
  expect(said[said.findLastIndex((c) => c.since === 7) + 1]).toMatchObject({ since: null, ended: "cut" });
  expect(b.chat()).toHaveLength(others);
  expect(hub.live()[0]!.ask).toBeUndefined();
  // The same chat goes on, under the same name, with the new program behind it.
  await a.call("call", { chat, method: "send", params: { text: "go on" } });
  expect(programs[2]!.calls).toEqual([["send", { text: "go on" }]]);
  // One that stops again right away is not started for ever.
  programs[2]!.dies("The Keyser engine stopped (code 3).");
  expect(programs).toHaveLength(3);
  expect(a.chat().at(-1)).toEqual({ type: "failed", message: "The Keyser engine stopped (code 3)." });
});

test("a chat nothing was said in starts fresh when its program stops, without a word", async () => {
  const { programs, screen } = setup();
  const a = screen();
  await a.call("open", { folder });
  programs[0]!.say({ type: "ready", state: state("s1"), items: [] });
  // A note, as after choosing another model, is nothing said, and nothing is saved for it.
  programs[0]!.say({ type: "item", item: { kind: "note", tone: "quiet", text: "Now using another model." } });
  programs[0]!.dies("The Keyser engine stopped.");
  expect(programs[1]!.args).toEqual(["--cwd", folder]);
  programs[1]!.say({ type: "ready", state: state("s2"), items: [] });
  expect(a.chat().map((e) => e.type)).toEqual(["ready", "item", "ready"]);
  // One that never got as far as being ready has a reason that starting it again would not change.
  const b = screen();
  await b.call("open", { folder });
  programs[2]!.dies("The Keyser engine stopped (code 1).");
  expect(programs).toHaveLength(3);
  expect(b.chat()).toEqual([{ type: "failed", message: "The Keyser engine stopped (code 1)." }]);
});

test("a program that cannot be started again says so, and can be tried once more", async () => {
  const { programs, screen, disk } = setup();
  const a = screen();
  await a.call("open", { folder });
  programs[0]!.say({ type: "ready", state: state("s1", "fix it"), items: [] });
  // An update that has taken the old program away and not put the new one in its place yet.
  disk.missing = true;
  programs[0]!.dies("The Keyser engine stopped.");
  expect(a.chat().at(-1)).toEqual({ type: "failed", message: "Keyser's own program is not where it was." });
  expect(await a.call("open", { folder, session: "s1" }).catch((e: Error) => e.message)).toContain("not where it was");
  disk.missing = false;
  await a.call("open", { folder, session: "s1" });
  expect(programs.at(-1)!.args).toEqual(["--cwd", folder, "--session", "s1"]);
});

test("stop ends a program that takes no notice of it, and one that says yes and carries on", async () => {
  const { programs, screen } = setup();
  const a = screen();
  const chat = await a.call<string>("open", { folder });
  const first = programs[0]!;
  first.say({ type: "ready", state: state("s1", "x"), items: [{ kind: "user", text: "x" }] });
  first.say({ type: "working", since: 7 });
  first.hangs = true;
  expect(await a.call("call", { chat, method: "stop" })).toBeNull();
  expect(first.killed).toContain("did not answer");
  const second = programs[1]!;
  second.say({ type: "ready", state: state("s1", "x"), items: [{ kind: "user", text: "x" }] });
  second.say({ type: "working", since: 8 });
  await a.call("call", { chat, method: "stop" });
  second.say({ type: "idle", status: "aborted" });
  second.say({ type: "working", since: 9 });
  await Bun.sleep(100);
  // It stopped as asked. What was begun afterwards is not touched.
  expect(second.killed).toBe("");
  await a.call("call", { chat, method: "stop" });
  await until("the end of work that would not stop", () => second.killed);
});

test("a program that says nothing is noticed, sooner when it has nothing to do", async () => {
  const { programs, screen } = setup();
  const a = screen();
  await a.call("open", { folder });
  const p = programs[0]!;
  p.say({ type: "ready", state: state("s1", "x"), items: [{ kind: "user", text: "x" }] });
  p.say({ type: "working", since: 7 });
  p.quiet(5000);
  expect(a.chat().at(-1)!.type).toBe("working");
  p.quiet(20_000);
  p.quiet(25_000);
  expect(a.chat().filter((e) => e.type === "activity")).toEqual([{ type: "activity", text: expect.stringContaining("not answering") }]);
  p.quiet(0);
  expect(a.chat().at(-1)).toEqual({ type: "activity", text: "" });
  p.quiet(60_000);
  expect(p.killed).toBe("");
  p.say({ type: "idle", status: "done" });
  p.open.push("goBack");
  p.quiet(60_000);
  expect(p.killed).toBe("");
  p.open.splice(0, 1, "send");
  p.quiet(30_000);
  expect(p.killed).toContain("did not answer");
});

test("a conversation closed a moment ago is opened again only once it is saved", async () => {
  const { programs, screen } = setup();
  const a = screen();
  const chat = await a.call<string>("open", { folder, session: "s1" });
  programs[0]!.say({ type: "ready", state: state("s1"), items: [] });
  let saved = () => {};
  programs[0]!.saving = new Promise((resolve) => (saved = resolve));
  const closing = a.call("close", { chat });
  const opening = a.call<string>("open", { folder, session: "s1" });
  await Bun.sleep(30);
  expect(programs).toHaveLength(1);
  saved();
  await Promise.all([closing, opening]);
  expect(programs).toHaveLength(2);
});

test("only the newest pictures of a long conversation are kept", async () => {
  const { programs, screen } = setup();
  const [a, late] = [screen(), screen()];
  const chat = await a.call<string>("open", { folder });
  const p = programs[0]!;
  p.say({ type: "ready", state: state("s1"), items: [] });
  for (let n = 1; n <= 30; n++) {
    const step = { n, tool: "browser", verb: "Looked at", what: "a page", state: "running" as const };
    p.say({ type: "item", item: { kind: "step", step } });
    p.say({ type: "step", step: { ...step, state: "ok", pictures: [{ mime: "image/png", data: String(n) }] } });
  }
  await late.call("attach", { chat });
  const ready = late.chat()[0] as Extract<ChatEvent, { type: "ready" }>;
  expect(ready.items).toHaveLength(30);
  expect(ready.items.flatMap((i) => (i.kind === "step" && i.step.pictures ? [i.step.n] : []))).toEqual([19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
});
