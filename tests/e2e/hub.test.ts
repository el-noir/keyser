// `keyser serve hub` with the real program behind it: work that nobody watches goes on, and is all there for whoever looks next.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HubEvent, LiveChat } from "../../packages/protocol/src/hub.ts";
import type { ChatEvent } from "../../packages/protocol/src/messages.ts";
import { app } from "../support/app.ts";
import { desk } from "../support/keyser.ts";
import { task } from "../support/standin.ts";

let d: ReturnType<typeof desk>;
let folder: string;
beforeEach(() => {
  d = desk();
  folder = realpathSync.native(d.project);
  writeFileSync(join(d.home, "config.json"), JSON.stringify({ model: "lab/small", sandbox: "off", gate: "off", approvals: "ask" }));
});
afterEach(() => d.close());

test("a conversation works on unwatched, waits with its question, and a late screen sees and answers it", async () => {
  const hub = app(d, ["hub"]);
  const events = hub.events as unknown as HubEvent[];
  const of = (chat: string) => events.flatMap((e): ChatEvent[] => (e.type === "chat" && e.chat === chat ? [e.event] : []));
  const until = async <T>(what: string, look: () => T | undefined | false): Promise<T> => {
    for (let i = 0; i < 300; i++) {
      const found = look();
      if (found) return found;
      await Bun.sleep(50);
    }
    throw new Error(`Never saw ${what}. Events: ${JSON.stringify(events).slice(-1500)}`);
  };
  const live = () => events.findLast((e) => e.type === "live")?.chats ?? ([] as LiveChat[]);

  const chat = await hub.call<string>("open", { folder });
  await until("ready", () => of(chat).some((e) => e.type === "ready"));
  await hub.call("call", { chat, method: "send", params: { text: task("make the file", [{ name: "bash", input: { command: "echo made > made.txt" } }, "It is made."]) } });
  await until("work starting", () => live()[0]?.since);
  // Nobody watches from here on.
  await hub.call("detach", { chat });
  const seen = of(chat).length;
  await until("the question in the list", () => live()[0]?.ask);
  expect(live()[0]).toMatchObject({ chat, folder, watchers: 0, ask: { kind: "command", body: "echo made > made.txt" } });
  expect(live()[0]!.title).toStartWith("make the file");
  expect(of(chat)).toHaveLength(seen);
  expect(existsSync(join(folder, "made.txt"))).toBe(false);

  // A screen that looks now is shown all of it: what was asked for, that work is going on, and the open question.
  await hub.call("attach", { chat });
  const shown = of(chat).slice(seen);
  expect(shown.map((e) => e.type)).toEqual(["ready", "working", "ask"]);
  const ready = shown[0] as Extract<ChatEvent, { type: "ready" }>;
  expect(ready.items.map((i) => i.kind)).toEqual(["user", "step"]);
  const ask = (shown[2] as Extract<ChatEvent, { type: "ask" }>).ask;
  await hub.call("call", { chat, method: "answer", params: { id: ask.id, answer: { choice: "yes" } } });
  await until("the end of the work", () => of(chat).some((e) => e.type === "idle"));
  expect(readFileSync(join(folder, "made.txt"), "utf8").trim()).toBe("made");
  expect(live()[0]).toMatchObject({ since: null, ended: "done", watchers: 1 });
  expect(live()[0]!.ask).toBeUndefined();

  // The saved conversation, asked for again, is the one that is running and not a second program.
  expect(await hub.call<string>("open", { folder, session: live()[0]!.session })).toBe(chat);
  await hub.call("close", { chat });
  expect(await hub.call<LiveChat[]>("live")).toEqual([]);
  await hub.close();
}, 60_000);

test("closing the hub in the middle of work saves the conversation", async () => {
  const hub = app(d, ["hub"]);
  const events = hub.events as unknown as HubEvent[];
  const chat = await hub.call<string>("open", { folder });
  await hub.call("call", { chat, method: "send", params: { text: task("never finished", [{ name: "bash", input: { command: "echo x" } }, "Not said."]) } });
  for (let i = 0; i < 300 && !events.some((e) => e.type === "chat" && e.event.type === "ask"); i++) await Bun.sleep(50);
  expect(await hub.close()).toBe(0);
  const saved = readdirSync(join(d.home, "sessions")).flatMap((dir) => readdirSync(join(d.home, "sessions", dir)));
  expect(saved.filter((f) => f.endsWith(".json"))).toHaveLength(1);
}, 60_000);
