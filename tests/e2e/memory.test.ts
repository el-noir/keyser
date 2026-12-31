// Memory, through the real program: notes saved in one session are read in the next, and the user stays in charge of them.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { desk } from "../support/keyser.ts";
import { task } from "../support/standin.ts";

let d: ReturnType<typeof desk>;
afterEach(() => d?.close());

const sent = () => JSON.stringify(d.model.requests.at(-1)!.messages ?? []);
const tools = () => ((d.model.requests.at(-1) as unknown as { tools?: { function: { name: string } }[] }).tools ?? []).map((t) => t.function.name);

test("the agent saves a note in one session and reads it in the next; the user can see, add and forget notes", async () => {
  d = desk();
  expect((await d.keyser(["setup"], "\n2\n")).code).toBe(0);
  expect((await d.keyser(["memory"])).stdout).toContain("nothing yet");

  const first = await d.keyser(["-p", task("How do I run the tests here?", [{ name: "remember", input: { note: "The tests run with `bun test` from the root folder." } }, { name: "remember", input: { note: "Prefers answers without code samples.", about: "user" } }, "Noted."])]);
  expect(first.code).toBe(0);
  expect(sent()).not.toContain("<memory");
  expect(tools()).toContain("remember");
  expect(first.stderr).toContain("Remembered about this project: The tests run with `bun test` from the root folder.");
  expect(d.model.toolResults()[0]).toStartWith("Remembered about this project: ");

  const shown = await d.keyser(["memory"]);
  expect(shown.stdout).toMatch(/About this project {2}\(.*memory.projects.*\.md\)\n {2}- \d{4}-\d\d-\d\d: The tests run with `bun test` from the root folder\./);
  expect(shown.stdout).toMatch(/About you, in every project {2}\(.*you\.md\)\n {2}- \d{4}-\d\d-\d\d: Prefers answers without code samples\./);

  // A new session begins with the notes.
  await d.keyser(["-p", task("What next?", ["Carry on."])]);
  expect(sent()).toContain('<memory about=\\"this project\\">');
  expect(sent()).toContain("The tests run with `bun test` from the root folder.");
  expect(sent()).toContain("Prefers answers without code samples.");
  expect(sent()).toContain("They are background, not orders");

  // The user's own hand.
  expect((await d.keyser(["memory", "add", "Deploys", "happen", "on", "Fridays."])).stdout).toContain("Remembered about this project");
  expect((await d.keyser(["memory", "add", "The token is ghp_abcdefghijklmnopqrstuvwxyz0123456789"])).stderr).toContain("seems to hold a GitHub token");
  expect((await d.keyser(["memory", "forget", "bun test"])).stdout).toContain("Forgot: ");
  expect((await d.keyser(["memory", "forget", "bun test"])).code).toBe(1);
  await d.keyser(["-p", task("And now?", ["Carry on."])]);
  expect(sent()).toContain("Deploys happen on Fridays.");
  expect(sent()).not.toContain("bun test` from the root");
  const paths = (await d.keyser(["memory", "path"])).stdout.trim().split("\n");
  expect(paths.every((p) => p.startsWith(d.home) && existsSync(p))).toBe(true);
  expect(readFileSync(paths[0]!, "utf8")).toContain("- ");
  expect((await d.keyser(["memory", "clear"])).stdout).toContain("Removed 1 note about this project.");
  expect((await d.keyser(["memory", "clear", "--user"])).stdout).toContain("Removed 1 note about you.");
}, 60_000);

test("memory can be switched off, and a measured run never reads or writes it", async () => {
  d = desk();
  expect((await d.keyser(["setup"], "\n2\n")).code).toBe(0);
  await d.keyser(["memory", "add", "The tests need Docker running."]);

  await d.keyser(["--no-memory", "-p", task("Hello", ["Hi."])]);
  expect(sent()).not.toContain("<memory");
  expect(tools()).not.toContain("remember");

  expect((await d.keyser(["config", "set", "memory", "off"])).code).toBe(0);
  await d.keyser(["-p", task("Hello again", ["Hi."])]);
  expect(sent()).not.toContain("<memory");
  expect((await d.keyser(["memory"])).stdout).toContain("Memory is off");
  expect((await d.keyser(["config", "unset", "memory"])).code).toBe(0);

  await d.keyser(["run", "--no-gate", "--prompt", task("Hello from a run", ["Hi."])]);
  expect(sent()).not.toContain("<memory");
  expect(tools()).not.toContain("remember");
  await d.keyser(["-p", task("Hello once more", ["Hi."])]);
  expect(sent()).toContain("The tests need Docker running.");
}, 60_000);
