import { expect, test } from "bun:test";
import type { ChatEvent, Step } from "../../../../packages/protocol/src/messages.ts";
import { apply, emptyTalk, rows, split, summary, type Talk } from "../../src/renderer/state/transcript.ts";

const play = (events: ChatEvent[], from: Talk = emptyTalk()) => events.reduce((talk, e) => apply(talk, e, 10_000), from);
const step = (n: number, more: Partial<Step> = {}): Step => ({ n, tool: "read", verb: "Read", what: `f${n}`, state: "running", ...more });
const user = (text: string, waiting = false): ChatEvent => ({ type: "item", item: { kind: "user", text, ...(waiting ? { waiting } : {}) } });

test("a turn gathers its steps, its answer and how long it took", () => {
  const talk = play([
    user("fix it"), { type: "working", since: 4_000 },
    { type: "item", item: { kind: "step", step: step(1) } }, { type: "step", step: step(1, { state: "ok" }) },
    { type: "delta", text: "All " }, { type: "delta", text: "fixed." }, { type: "idle", status: "done" },
  ]);
  expect(talk.since).toBeNull();
  expect(talk.turns).toHaveLength(1);
  expect(talk.turns[0]).toMatchObject({ asked: "fix it", seconds: 6, blocks: [{ kind: "steps", steps: [{ n: 1, state: "ok" }] }, { kind: "text", text: "All fixed." }] });
});

test("words said during the work stay in its turn, and later ones start another", () => {
  const talk = play([user("a"), { type: "working", since: 1 }, user("also b", true), user("and c"), { type: "idle", status: "done" }, user("next")]);
  expect(talk.turns.map((t) => t.asked)).toEqual(["a", "next"]);
  expect(talk.turns[0]!.blocks).toEqual([{ kind: "said", text: "also b" }, { kind: "said", text: "and c" }]);
});

test("questions come and go, and stopping takes them all away", () => {
  const view = { id: 1, kind: "command" as const, title: "", body: "ls", plain: [], why: "", canStopAsking: false, options: [] };
  const asked = play([user("a"), { type: "working", since: 1 }, { type: "ask", ask: view }, { type: "ask", ask: { ...view, id: 2 } }, { type: "asked", id: 1 }]);
  expect(asked.asks.map((a) => a.id)).toEqual([2]);
  expect(play([{ type: "idle", status: "aborted" }], asked).asks).toEqual([]);
});

test("the answer is what follows the last step", () => {
  const steps = { kind: "steps" as const, steps: [step(1)] };
  const text = (t: string) => ({ kind: "text" as const, text: t });
  expect(split([text("Looking."), steps, text("Done.")])).toEqual({ work: [text("Looking."), steps], answer: [text("Done.")] });
  expect(split([text("Hello.")])).toEqual({ work: [], answer: [text("Hello.")] });
});

test("files read one after the other share a line", () => {
  const found = rows([step(1), step(2), step(3, { tool: "edit", verb: "Edit" }), step(4), step(5, { state: "failed" })]);
  expect(found.map((r) => r.steps.map((s) => s.n))).toEqual([[1, 2], [3], [4], [5]]);
});

test("a run of steps is summed up in a few words", () => {
  const steps = [step(1, { path: "a.ts", state: "ok" }), step(2, { path: "a.ts", state: "ok" }), step(3, { path: "b.ts", state: "ok" }), step(4, { tool: "edit", path: "a.ts", state: "ok" }), step(5, { tool: "bash", state: "failed" }), step(6, { tool: "web_fetch", state: "ok" })];
  expect(summary(steps)).toBe("read 2 files, changed 1, ran 1 command, 1 other step");
  expect(summary([step(1, { tool: "write", path: "a.ts" })])).toBe("changed 1 file");
  expect(summary([])).toBe("");
  expect(summary([step(1, { tool: "browser" }), step(2, { tool: "browser" }), step(3, { tool: "lsp" })])).toBe("used the browser 2 times, 1 other step");
});

test("an answer lost on the way is taken back before it is given again", () => {
  const lost = play([user("a"), { type: "working", since: 1 }, { type: "delta", text: "Half an ans" }, { type: "delta", text: "", back: 11 }]);
  expect(lost.turns[0]!.blocks.filter((b) => b.kind === "text" && b.text)).toEqual([]);
  expect(play([{ type: "delta", text: "Half an answer." }], lost).turns[0]!.blocks).toEqual([{ kind: "text", text: "Half an answer." }]);
  // Also when something was typed while it was written.
  const typed = play([user("a"), { type: "working", since: 1 }, { type: "delta", text: "Half an ans" }, user("b"), { type: "delta", text: "", back: 11 }, { type: "delta", text: "Half an answer." }]);
  expect(typed.turns[0]!.blocks).toEqual([{ kind: "said", text: "b" }, { kind: "text", text: "Half an answer." }]);
});
