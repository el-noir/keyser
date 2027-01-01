import { expect, test } from "bun:test";
import { nextLength } from "../../src/renderer/features/chat/smooth.ts";
import { readLook } from "../../src/renderer/state/look.ts";
import type { ChatEvent } from "../../../../packages/protocol/src/messages.ts";
import type { Chat } from "../../src/renderer/state/chats.ts";
import { miniOf, nextMini, opening, pickMini, quick } from "../../src/renderer/state/mini.ts";
import { apply, emptyTalk, kindOf, tape, type Talk } from "../../src/renderer/state/transcript.ts";

const step = (n: number, tool: string, state: "running" | "ok" = "running") => ({ n, tool, verb: tool, what: "x", state });

test("where the time of an answer went is told from when each step began and ended", () => {
  let talk: Talk = { ...emptyTalk(), status: "ready" };
  const at = (event: Parameters<typeof apply>[1], now: number) => void (talk = apply(talk, event, now));
  at({ type: "item", item: { kind: "user", text: "fix it" } }, 1000);
  at({ type: "working", since: 1000 }, 1000);
  at({ type: "item", item: { kind: "step", step: step(1, "read") } }, 3000);
  at({ type: "step", step: step(1, "read", "ok") }, 3500);
  at({ type: "item", item: { kind: "step", step: step(2, "bash") } }, 5000);
  // Still running: it reaches to now.
  const live = tape(talk.turns[0]!, 7000);
  expect(live.parts.map((p) => [p.kind, Math.round(p.seconds * 10) / 10])).toEqual([["think", 2], ["read", 0.5], ["think", 1.5], ["run", 2]]);
  expect(live.parts.reduce((sum, p) => sum + p.size, 0)).toBeCloseTo(1);
  at({ type: "step", step: step(2, "bash", "ok") }, 8000);
  at({ type: "idle", status: "done" }, 9000);
  const done = tape(talk.turns[0]!, 99_000);
  expect([done.model, done.tools]).toEqual([4.5, 3.5]);
  expect(done.parts.at(-1)).toMatchObject({ kind: "think", seconds: 1 });
});

test("a conversation that was opened again has no times, and so no strip", () => {
  const talk = apply(emptyTalk(), { type: "ready", state: null as never, items: [{ kind: "user", text: "hello" }, { kind: "step", step: step(-1, "read", "ok") }] }, 5000);
  expect(tape(talk.turns[0]!, 6000).parts).toEqual([]);
});

test("steps are coloured by what they are", () => {
  expect(["read", "search", "edit", "write", "bash", "browser", "todo"].map(kindOf)).toEqual(["read", "read", "edit", "edit", "run", "web", "other"]);
});

test("text that arrived in one piece is shown in a few steps, and always ends whole", () => {
  let shown = 0;
  let frames = 0;
  while (shown < 900 && frames < 200) {
    shown = nextLength(shown, 900);
    frames++;
  }
  expect(shown).toBe(900);
  expect(frames).toBeGreaterThan(10);
  expect(frames).toBeLessThan(70);
  expect(nextLength(900, 900)).toBe(900);
});

test("a saved look with something unknown in it falls back to how the app starts", () => {
  expect(readLook(null)).toEqual({ accent: "ember", motion: "full", follow: true, mini: true, pinned: false });
  expect(readLook('{"accent":"ocean","motion":"calm","follow":false,"mini":false,"pinned":true}')).toEqual({ accent: "ocean", motion: "calm", follow: false, mini: false, pinned: false });
  expect(readLook('{"accent":"plaid","motion":"wild","follow":"yes"}')).toEqual({ accent: "ember", motion: "full", follow: true, mini: true, pinned: false });
  expect(readLook("not json")).toEqual({ accent: "ember", motion: "full", follow: true, mini: true, pinned: false });
});

test("the small window is told about the chat that most needs a look", () => {
  const chat = (key: string, events: ChatEvent[], at = 1000): Chat => ({ key, engine: key, title: key, draft: "", talk: events.reduce((talk, event) => apply(talk, event, at), { ...emptyTalk(), status: "ready" } as Talk) });
  const asked: ChatEvent[] = [{ type: "item", item: { kind: "user", text: "add the tax" } }, { type: "working", since: 1000 }];
  const editing = chat("a", [...asked, { type: "item", item: { kind: "step", step: { n: 1, tool: "edit", verb: "Edit", what: "src/cart.ts", path: "src/cart.ts", state: "running", diff: [{ sign: "-", text: "old" }, { sign: "+", text: "new" }] } } }]);
  const view = miniOf(editing, 2000);
  expect(view).toMatchObject({ phase: "working", headline: "Editing", subject: "cart.ts", kind: "edit", steps: 1 });
  expect(view.lines).toEqual([{ sign: "-", text: "old" }, { sign: "+", text: "new" }]);
  // Work that ended a moment ago is still news. Later it is not.
  const over = chat("b", [...asked, { type: "idle", status: "" }]);
  expect(miniOf(over, 1500).phase).toBe("done");
  // What came of the work is said: the answer's opening words without their marks, and how much was changed.
  const fixed = chat("e", [...asked, { type: "item", item: { kind: "step", step: { n: 1, tool: "edit", verb: "Edit", what: "src/cart.ts", path: "src/cart.ts", state: "ok", diff: [{ sign: "-", text: "old" }, { sign: "+", text: "new" }, { sign: "+", text: "more" }] } } }, { type: "item", item: { kind: "text", text: "\n**Fixed.** The total uses `quantity` now.\n\nMore below." } }, { type: "idle", status: "" }]);
  expect(miniOf(fixed, 1500)).toMatchObject({ phase: "done", subject: "Fixed. The total uses quantity now.", changed: { files: 1, added: 2, removed: 1 } });
  expect(miniOf(over, 1500)).toMatchObject({ subject: "add the tax" });
  expect(miniOf(over, 1500).changed).toBeUndefined();
  // A receipt that says the work was proved shows as such. One that says nothing was proved adds no word.
  const receipt = (result: "proved" | "unverified"): ChatEvent => ({ type: "item", item: { kind: "receipt", receipt: { result, short: [], rows: [], files: [], costUsd: null, seconds: 1 } } });
  const ended = (result: "proved" | "unverified") => chat(result, [...asked, { type: "item", item: { kind: "text", text: "Done." } }, receipt(result), { type: "idle", status: "" }]);
  expect(miniOf(ended("proved"), 1500)).toMatchObject({ phase: "done", subject: "Done.", proved: true });
  expect(miniOf(ended("unverified"), 1500).proved).toBeUndefined();
  expect(opening("## Result\n- [the guide](https://example.com) says so")).toBe("Result");
  expect(opening("```ts\nconst a = 1;\n```")).toBe("const a = 1;");
  expect(opening("- see [the guide](https://example.com)")).toBe("see the guide");
  expect(miniOf(over, 60_000).phase).toBe("idle");
  // Work under way comes before work that is over, whichever chat is in front.
  expect(pickMini([over, editing], "b", 1500)?.chat.key).toBe("a");
  expect(pickMini([], "", 0)).toBeUndefined();
  // A question comes before everything. A yes can be given from the small window for a command, not for a change.
  const question = (kind: "command" | "change") => chat(kind, [...asked, { type: "ask", ask: { id: 7, kind, title: "Run this command?", body: "rm -rf build", plain: [], why: "", canStopAsking: false, options: [] } }]);
  expect(miniOf(question("command"), 2000)).toMatchObject({ phase: "asking", ask: { id: 7, body: "rm -rf build", quick: true } });
  expect(miniOf(question("change"), 2000).ask?.quick).toBe(false);
  expect(pickMini([editing, question("command")], "a", 2000)?.chat.key).toBe("command");
  // Turned to another chat at work, the small window stays on it. A question still comes first, and once
  // nothing is at work the choice no longer counts.
  const reading = chat("c", [...asked, { type: "item", item: { kind: "step", step: step(1, "read") } }]);
  expect(pickMini([editing, reading], "a", 2000)?.chat.key).toBe("a");
  expect(nextMini([editing, reading, over], "a", 2000)).toBe("c");
  expect(nextMini([editing, reading, over], "c", 2000)).toBe("a");
  expect(nextMini([editing, over], "a", 2000)).toBe("a");
  expect(pickMini([editing, reading], "a", 2000, "c")?.chat.key).toBe("c");
  expect(pickMini([editing, reading, question("command")], "a", 2000, "c")?.chat.key).toBe("command");
  expect(pickMini([over, chat("d", [])], "d", 60_000, "b")?.chat.key).toBe("d");
});

test("a yes can be given from the small window only where the words say all there is to judge", () => {
  const ask = (body: string, kind = "command", plain: string[] = []) => ({ kind, body, plain });
  expect(quick(ask("npm test"))).toBe(true);
  expect(quick(ask("example.com", "site"))).toBe(true);
  // Several lines are fine: they are shown as lines.
  expect(quick(ask("echo ok\n\tnpm test"))).toBe(true);
  expect(quick(ask("src/cart.ts", "change"))).toBe(false);
  expect(quick(ask("Which one?", "question"))).toBe(false);
  expect(quick(ask("   "))).toBe(false);
  // What calls for care is answered where the caution is shown.
  expect(quick(ask("sudo rm -rf /", "command", ["Careful: this runs with administrator rights."]))).toBe(false);
  // Characters that hide, or that turn the reading order round, are never judged at a glance.
  expect(quick(ask("echo safe\u202e; rm -rf ~"))).toBe(false);
  expect(quick(ask("echo a\u200bb"))).toBe(false);
  expect(quick(ask("echo a\rb"))).toBe(false);
});
