// What a reopened conversation shows, beyond the messages themselves.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@agent-harness/core/types.ts";
import { removeDir, tmp } from "../../core/test/helpers.ts";
import { keepWriting, leftWriting } from "../src/serve/beside.ts";
import { transcript } from "../src/serve/transcript.ts";

const user = (text: string): Message => ({ role: "user", text });
const answer = (text: string): Message => ({ role: "assistant", text, toolCalls: [] });
const call: Message = { role: "assistant", text: "", toolCalls: [{ id: "1", name: "bash", input: { command: "rm a.txt" } }] };
const declined = (words: string): Message => ({ role: "tool", results: [{ id: "1", name: "bash", output: `The user declined this call, so it was not run.${words}`, isError: true }] });
const brief = (messages: Message[], said?: string[]) => transcript(messages, said, "tidy up").map((i) => (i.kind === "step" ? `${i.step.tool} ${i.step.state}` : "text" in i ? `${i.kind}: ${i.text}` : i.kind));

test("words typed into a permission question are shown where they were said", () => {
  const talk = [user("tidy up"), call, declined(" The user said: Move it instead."), answer("Moved.")];
  const shown = ["user: tidy up", "bash failed", "user: Move it instead.", "text: Moved."];
  expect(brief(talk, ["tidy up", "Move it instead."])).toEqual(shown);
  expect(brief(talk)).toEqual(shown);
  // A plain no has no words, and words that the person never typed are not put into their mouth.
  expect(brief([user("tidy up"), call, declined("")], ["tidy up"])).toEqual(["user: tidy up", "bash failed"]);
  expect(brief(talk, ["tidy up"])).not.toContain("user: Move it instead.");
});

const home = process.env.KEYSER_HOME;
const homes: string[] = [];
afterEach(() => {
  if (home === undefined) delete process.env.KEYSER_HOME;
  else process.env.KEYSER_HOME = home;
  homes.splice(0).forEach(removeDir);
});

test("half an answer that a crash left is kept, also when the person typed more while it was written", () => {
  homes.push((process.env.KEYSER_HOME = tmp("keyser-writing-")));
  const left = (messages: Message[]) => leftWriting("/work/app", "one", messages);
  const half = { at: 1, text: "The first half" };
  keepWriting("/work/app", "one", 1, "The first half\n");
  expect(left([user("go")])).toEqual(half);
  expect(left([user("go"), user("and the tests")])).toEqual(half);
  // The answer came after all: what was kept of it is old, and is gone from then on.
  expect(left([user("go"), answer("The whole answer")])).toBeUndefined();
  expect(left([user("go")])).toBeUndefined();
});
