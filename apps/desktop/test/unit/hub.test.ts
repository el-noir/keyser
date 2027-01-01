// The app's side of a hub that is lost and replaced, with a stand-in for the hub.
import { expect, mock, test } from "bun:test";
import type { LiveChat } from "../../../../packages/protocol/src/hub.ts";

interface Said { (event: unknown): void }
const hubs: { said: Said; asked: string[]; named: number }[] = [];
let slow = 0;
mock.module("../../src/main/log.ts", () => ({ log() {} }));
mock.module("../../src/main/engine.ts", () => ({
  Engine: class {
    me: (typeof hubs)[number];
    constructor(_args: unknown, _folder: unknown, said: Said) {
      hubs.push((this.me = { said, asked: [], named: 0 }));
    }
    async call(method: string, params: { session?: string; chat?: string; mode?: string }, first?: (result: unknown) => void) {
      this.me.asked.push([method, params.session ?? params.chat, params.mode].filter(Boolean).join(" "));
      if (method !== "open") return null;
      if (slow) await Bun.sleep(slow);
      const at = `chat-${++this.me.named}`;
      first?.(at);
      return at;
    }
    busy() {}
    close() {}
  },
}));
const hub = await import("../../src/main/hub.ts");
const now = () => hubs.at(-1)!;
const live = (...rows: [chat: string, session: string, pid?: number][]) => now().said({ type: "live", chats: rows.map(([chat, session, pid]) => ({ chat, session, title: session, folder: "/tmp", since: null, watchers: 1, mode: "ask", ...(pid ? { pid } : {}) }) satisfies LiveChat) });

test("when the hub is lost, closing one chat never ends another that has its old name in the next hub", async () => {
  const saving = Bun.spawn(["sleep", "0.5"]);
  const a = await hub.openChat("/tmp", "A", () => {});
  await hub.openChat("/tmp", "B", () => {});
  live(["chat-1", "A", saving.pid], ["chat-2", "B"]);
  now().said({ type: "failed", message: "gone" });
  await Bun.sleep(100);
  // A is still saving, so B comes first. It is asked for with the questions it had before.
  expect(now().asked).toEqual(["open B ask"]);
  hub.closeChat(a);
  await saving.exited;
  await Bun.sleep(150);
  expect(now().asked).toEqual(["open B ask"]);
});

test("a chat that is closed while the next hub opens it is ended there", async () => {
  const before = Date.now;
  // Long after the hub was lost the last time, or it would not be started again.
  Date.now = () => before() + 120_000;
  try {
    const c = await hub.openChat("/tmp", "C", () => {});
    live(["chat-2", "C"]);
    slow = 100;
    now().said({ type: "failed", message: "gone" });
    await Bun.sleep(30);
    hub.closeChat(c);
    await Bun.sleep(200);
    expect(now().asked).toContain("open C ask");
    expect(now().asked.filter((m) => m.startsWith("close"))).toHaveLength(1);
  } finally {
    Date.now = before;
  }
});
