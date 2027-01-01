import { expect, test } from "bun:test";
import type { Item, Step } from "@agent-harness/protocol/messages.ts";
import { ending, lasted, projectName, turns } from "../page/talk.ts";

const step = (n: number): Item => ({ kind: "step", step: { n, tool: "bash", verb: "Ran", what: "x", state: "ok" } as Step });

test("what was said and done is grouped under the message that asked for it", () => {
  const all = turns([{ kind: "user", text: "one" }, { kind: "text", text: "a" }, { kind: "text", text: "b" }, step(1), step(2), { kind: "user", text: "wait", waiting: true }, step(3), { kind: "note", text: "n", tone: "quiet" }, { kind: "user", text: "two" }]);
  expect(all.map((t) => t.asked)).toEqual(["one", "two"]);
  expect(all[0]!.blocks.map((b) => (b.kind === "steps" ? b.steps.length : b.kind === "text" ? b.text : b.kind))).toEqual(["ab", 2, "said", 1, "note"]);
  // A saved conversation can begin in the middle.
  expect(turns([step(1)])).toMatchObject([{ asked: "", blocks: [{ kind: "steps" }] }]);
});

test("times, folders and endings read plainly", () => {
  expect([lasted(4000), lasted(61_000), lasted(3 * 3600_000 + 120_000), lasted(-5)]).toEqual(["4 s", "1 min", "3 h 2 min", "0 s"]);
  expect([projectName("/home/me/shop-api/"), projectName("E:\\work\\keyser"), projectName("/")]).toEqual(["shop-api", "keyser", "/"]);
  expect([ending(undefined), ending("done"), ending("aborted"), ending("error")]).toEqual(["Waiting for you", "Finished", "Stopped", "Stopped on a problem"]);
});
