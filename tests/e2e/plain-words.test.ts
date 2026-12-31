// Plain words, through the real program: the model is told who it writes for, and the receipt is in everyday words.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { desk } from "../support/keyser.ts";
import { task } from "../support/standin.ts";

let d: ReturnType<typeof desk>;
afterEach(() => d?.close());

const system = (request: { messages?: { role: string }[] }) => JSON.stringify((request.messages ?? []).filter((m) => m.role === "system"));
const WORK = [{ name: "write", input: { path: "hello.js", content: "console.log('hi');\n" } }, { name: "bash", input: { command: "node hello.js" } }, "Done."];

test("--words plain tells the model who it writes for and gives the receipt in everyday words", async () => {
  d = desk();
  expect((await d.keyser(["setup"], "\n2\n")).code).toBe(0);
  const usual = await d.keyser(["--approvals", "full-auto", "-p", task("Make a greeting", WORK)]);
  expect(usual.code).toBe(0);
  expect(system(d.model.requests.at(-1)!)).not.toContain("does not write code");
  expect(usual.stderr).toContain("CHECKED");
  expect(usual.stderr).not.toContain("How we know");

  const plain = await d.keyser(["--approvals", "full-auto", "--words", "plain", "-p", task("Make another greeting", WORK)]);
  expect(plain.code).toBe(0);
  expect(system(d.model.requests.at(-1)!)).toContain("The user does not write code.");
  expect(plain.stderr).toContain("CHECKED: something that could have failed was run after the last change, and it passed.");
  expect(plain.stderr).toContain("How we know");
  expect(plain.stderr).toContain("1 other command was run after the last change: it passed.");
  expect(plain.stderr).toContain("None of this is the AI model's own word.");
  // The saved receipt can be read either way afterwards.
  expect((await d.keyser(["receipt"])).stdout).toContain("Also ran");
  expect((await d.keyser(["receipt", "--words", "plain"])).stdout).toContain("What it means");
  expect((await d.keyser(["--words", "simple", "-p", "x"])).stderr).toContain("--words must be plain or technical.");
}, 60_000);

test("the setting is kept, a project can ask for plain words but cannot take them away, and /words switches mid-session", async () => {
  d = desk();
  expect((await d.keyser(["setup"], "\n2\n")).code).toBe(0);
  expect((await d.keyser(["config", "set", "words", "plain"])).code).toBe(0);
  expect(JSON.parse(readFileSync(join(d.home, "config.json"), "utf8")).words).toBe("plain");
  expect((await d.keyser(["config", "set", "words", "simple"])).stderr).toContain('"words" must be plain or technical.');
  mkdirSync(join(d.project, ".keyser"));
  writeFileSync(join(d.project, ".keyser", "config.json"), JSON.stringify({ words: "technical" }));
  const run = await d.keyser(["--approvals", "full-auto", "-p", task("Make a greeting", WORK)]);
  expect(system(d.model.requests.at(-1)!)).toContain("The user does not write code.");
  expect(run.stderr).toContain("What it means");

  // In a session, switching back is said to the model in the conversation: its first instructions are never rewritten.
  const session = await d.keyser(["--plain", "--approvals", "full-auto"], `/words technical\n${task("Say hello", ["Hello."])}\n/words\n/quit\n`);
  expect(session.stderr).toContain("Technical words from here on, for this session.");
  expect(session.stderr).toContain("Words are technical.");
  expect(JSON.stringify(d.model.requests.at(-1)!.messages)).toContain("The user switched plain words off.");
}, 60_000);
