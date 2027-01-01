import { expect, test } from "bun:test";
import type { ChatEvent } from "../../../../packages/protocol/src/messages.ts";
import { together } from "../../src/renderer/state/arrive.ts";

const delta = (text: string): ChatEvent => ({ type: "delta", text });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("the first thing said is taken in at once, and what follows closely all together and in order", async () => {
  const seen: string[] = [];
  const arrive = together((chat, event) => seen.push(`${chat} ${event.type === "delta" ? event.text : event.type}`), 20);
  arrive("a", delta("1"));
  expect(seen).toEqual(["a 1"]);
  arrive("a", delta("2"));
  arrive("b", delta("3"));
  arrive("a", { type: "idle", status: "done" });
  expect(seen).toHaveLength(1);
  await wait(60);
  expect(seen).toEqual(["a 1", "a 2", "b 3", "a idle"]);
  // After a pause nothing is held back again.
  arrive("b", delta("4"));
  expect(seen.at(-1)).toBe("b 4");
});

test("one thing that goes wrong does not lose what came with it", async () => {
  const seen: string[] = [];
  const wrong: unknown[] = [];
  const before = globalThis.reportError;
  globalThis.reportError = (e) => void wrong.push(e);
  const arrive = together((_, event) => {
    if (event.type === "plan") throw new Error("odd");
    seen.push(event.type);
  }, 10);
  arrive("a", { type: "activity", text: "" });
  arrive("a", { type: "plan", steps: [] });
  arrive("a", delta("2"));
  await wait(40);
  globalThis.reportError = before;
  expect(seen).toEqual(["activity", "delta"]);
  expect(wrong).toHaveLength(1);
});
