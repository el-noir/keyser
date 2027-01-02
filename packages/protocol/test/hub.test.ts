import { expect, test } from "bun:test";
import { emptyMirror, fold, snapshot } from "../src/hub.ts";
import type { ChatEvent, ChatState, Step } from "../src/messages.ts";

const state = { id: "s1", title: "fix it" } as ChatState;
const step = (n: number, s: Step["state"]): Step => ({ n, tool: "bash", verb: "Ran", what: "ls", state: s });
const all = (events: ChatEvent[]) => events.reduce(fold, emptyMirror());

test("a screen that arrives in the middle of the work is shown all of it", () => {
  const m = all([
    { type: "ready", state, items: [] },
    { type: "item", item: { kind: "user", text: "fix it" } },
    { type: "working", since: 5 },
    { type: "delta", text: "Look" },
    { type: "delta", text: "ing." },
    { type: "item", item: { kind: "step", step: step(1, "running") } },
    { type: "step", step: step(1, "ok") },
    { type: "item", item: { kind: "user", text: "and the tests" } },
    { type: "plan", steps: [{ mark: "~", text: "look" }] },
    { type: "delta", text: "Now" },
    { type: "ask", ask: { id: 1, kind: "command", title: "Run this command?", body: "rm x", plain: [], why: "", canStopAsking: false, options: [] } },
  ]);
  expect(snapshot(m)).toEqual([
    { type: "ready", state, items: [
      { kind: "user", text: "fix it" },
      { kind: "text", text: "Looking." },
      { kind: "step", step: step(1, "ok") },
      // Said while the agent was busy, so it stays inside the work when it is shown again.
      { kind: "user", text: "and the tests", waiting: true },
      { kind: "text", text: "Now" },
    ] },
    { type: "working", since: 5 },
    { type: "plan", steps: [{ mark: "~", text: "look" }] },
    { type: "ask", ask: expect.objectContaining({ id: 1, body: "rm x" }) },
  ]);
});

test("finished work leaves no question and no plan behind, and an unknown event changes nothing", () => {
  const working = all([{ type: "ready", state, items: [] }, { type: "working", since: 5 }, { type: "ask", ask: { id: 2 } as never }, { type: "plan", steps: [{ mark: " ", text: "a" }] }]);
  expect(fold(working, { type: "page" } as never)).toBe(working);
  const done = fold(working, { type: "idle", status: "done" });
  expect(snapshot(done)).toEqual([{ type: "ready", state, items: [] }]);
  expect(snapshot(fold(emptyMirror(), { type: "failed", message: "no model" }))).toEqual([{ type: "failed", message: "no model" }]);
  expect(snapshot(emptyMirror())).toEqual([]);
});

test("an answer lost on the way is taken back, whole or down to what stood before it, and is not there twice", () => {
  const m = all([{ type: "ready", state, items: [] }, { type: "working", since: 5 }, { type: "delta", text: "First.\n\n" }, { type: "delta", text: "Half an ans" }, { type: "delta", text: "", back: 11 }]);
  expect(m.items).toEqual([{ kind: "text", text: "First.\n\n" }]);
  expect(fold(m, { type: "delta", text: "Half an answer." }).items).toEqual([{ kind: "text", text: "First.\n\nHalf an answer." }]);
  const gone = fold(all([{ type: "ready", state, items: [] }, { type: "working", since: 5 }, { type: "delta", text: "Ha" }]), { type: "delta", text: "", back: 2 });
  expect(gone).toMatchObject({ items: [], writing: false });
  // What the person typed while it was written stays, and the answer goes on both sides of it.
  const typed = all([{ type: "ready", state, items: [] }, { type: "working", since: 5 }, { type: "delta", text: "First.\n\nHalf " }, { type: "item", item: { kind: "user", text: "and b" } }, { type: "delta", text: "an ans" }, { type: "delta", text: "", back: 11 }]);
  expect(typed.items).toEqual([{ kind: "text", text: "First.\n\n" }, { kind: "user", text: "and b", waiting: true }]);
  expect(typed.writing).toBe(false);
  // With nothing there, there is nothing to take back.
  expect(fold(gone, { type: "delta", text: "", back: 9 }).items).toEqual([]);
});
