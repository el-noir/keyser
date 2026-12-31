// Worker agents: several at once, each in its own copy of the project, with their work brought back together.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { desk } from "../support/keyser.ts";
import { inner, task, type Request } from "../support/standin.ts";

let d: ReturnType<typeof desk>;
afterEach(() => d?.close());

const read = (name: string) => readFileSync(join(d.project, name), "utf8");
const about = (request: Request, words: string) => JSON.stringify(request.messages[1]).includes(words);
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
const edit = (path: string, old: string, next: string) => ({ name: "edit", input: { path, old, new: next } });
const jobs = (...each: string[]) => ({ name: "workers", input: { jobs: each.join("\n---\n") } });

async function start() {
  d = desk();
  expect((await d.keyser(["config", "set", "model", "lab/small"])).code).toBe(0);
}

test("three workers at once: separate files come back, changes in different lines are combined, and a clash is reported, not overwritten", async () => {
  await start();
  d.file("a.js", "export const a = 1;\n");
  d.file("b.js", "export const b = 1;\n");
  d.file("shared.txt", lines(12));
  d.file("title.txt", "Title: draft\n");
  d.file("old.txt", "old\n");
  // Where no sandbox holds commands (Windows), a worker's commands are refused unless asking is off.
  const run = await d.keyser([...(process.platform === "win32" ? ["--approvals", "full-auto"] : []), "-p", task("Update the three modules", [
    jobs(
      inner("Module A\nWORKER-A: set a to 2 in a.js, and change the first line of shared.txt.", [edit("a.js", "a = 1", "a = 2"), edit("shared.txt", "line 1\n", "line 1 from A\n"), edit("title.txt", "draft", "from A"), "A is done."]),
      inner("Module B\nWORKER-B: set b to 2 in b.js, and change the last line of shared.txt.", [edit("b.js", "b = 1", "b = 2"), edit("shared.txt", "line 12\n", "line 12 from B\n"), edit("title.txt", "draft", "from B"), { name: "write", input: { path: "docs/new.md", content: "new\n" } }, "B is done."]),
      inner("Cleanup\nWORKER-C: remove the old file and say so. Nothing else needs to change here.", [{ name: "bash", input: { command: "bun -e \"require('fs').rmSync('old.txt')\"" } }, "C is done."]),
    ),
    "All three are in.",
  ])]);
  expect(run.code).toBe(0);
  expect(run.stdout).toBe("All three are in.\n");

  // Each worker's own file came back, and so did a new file in a new folder.
  expect(read("a.js")).toBe("export const a = 2;\n");
  expect(read("b.js")).toBe("export const b = 2;\n");
  expect(read("docs/new.md")).toBe("new\n");
  // What a worker's command removed is removed here.
  expect(existsSync(join(d.project, "old.txt"))).toBe(false);
  // Both changed shared.txt, in different lines: the project has both changes.
  expect(read("shared.txt")).toBe(lines(12).replace("line 1\n", "line 1 from A\n").replace("line 12\n", "line 12 from B\n"));
  // Both changed the same line of title.txt. The first to finish is in the project; the other is kept beside it, untouched.
  const title = read("title.txt");
  expect(["Title: from A\n", "Title: from B\n"]).toContain(title);
  const report = d.model.toolResults()[0]!;
  const clash = /CLASH in title\.txt: .*The worker's version is at (.+?); read both/.exec(report);
  expect(clash).not.toBeNull();
  expect(readFileSync(clash![1]!, "utf8")).toBe(title === "Title: from A\n" ? "Title: from B\n" : "Title: from A\n");
  expect(report.match(/CLASH in/g)?.length).toBe(1);
  expect(report).toContain("## Worker 1: Module A");
  expect(report).toContain("Combined with changes already in the project (read these again before relying on them): shared.txt");
  expect(report).toContain("Its report:\nA is done.");
  expect(report).toContain("## Worker 3: Cleanup");

  // Each worker had its own conversation, was told what it is, and could not start workers of its own.
  for (const name of ["WORKER-A", "WORKER-B", "WORKER-C"]) {
    const first = d.model.requests.find((r) => about(r, name) && !about(r, "Update the three modules"))!;
    expect(JSON.stringify(first.messages[1])).toContain("You are a worker for another agent");
    expect(first.tools!.map((t) => t.function.name)).not.toContain("workers");
    expect(first.tools!.map((t) => t.function.name)).toContain("bash");
  }
  expect(d.model.requests[0]!.tools!.map((t) => t.function.name)).toContain("workers");
  expect(run.stderr).toContain("worker 2 started: Module B");
}, 120_000);

test("a worker that fails brings nothing back, and the others still do", async () => {
  await start();
  d.file("a.js", "export const a = 1;\n");
  d.file("b.js", "export const b = 1;\n");
  // The provider refuses one worker after its first edit.
  d.model.control.fault = (request) => (about(request, "WORKER-BAD") && !about(request, "Change both") && request.messages.some((m) => m.role === "tool") ? { status: 401, body: "invalid api key" } : undefined);
  const run = await d.keyser(["-p", task("Change both", [
    jobs(
      inner("Good one\nWORKER-GOOD: set a to 2 in a.js and report back when it is done.", [edit("a.js", "a = 1", "a = 2"), "Done."]),
      inner("Bad one\nWORKER-BAD: set b to 2 in b.js and report back when it is done.", [edit("b.js", "b = 1", "b = 2"), "Done."]),
    ),
    "One of two.",
  ])], undefined, { KEYSER_BACKOFF_MS: "2" });
  expect(run.code).toBe(0);
  expect(read("a.js")).toBe("export const a = 2;\n");
  expect(read("b.js")).toBe("export const b = 1;\n");
  const report = d.model.toolResults()[0]!;
  expect(report).toContain("Brought into the project: a.js");
  expect(report).toMatch(/## Worker 2: Bad one\nIt stopped early \(.*401.*\), so NONE of its changes were brought into the project\. Its copy is kept at /);
  // The copy really holds what it had done, for whoever wants to look.
  const copy = /Its copy is kept at (.+?)\.\n/.exec(report + "\n")![1]!;
  expect(readFileSync(join(copy, "b.js"), "utf8")).toBe("export const b = 2;\n");
}, 120_000);

test("a worker takes no step the permission setting would ask about, and bad calls are sent back", async () => {
  await start();
  d.file("a.js", "export const a = 1;\n");
  // With no sandbox to hold commands, the default setting asks before each one, and a worker cannot ask.
  const run = await d.keyser(["--sandbox", "off", "-p", task("Change a", [
    jobs(inner("Careful one\nWORKER-CAREFUL: set a to 2 in a.js, then run the script that writes ran.txt.", [edit("a.js", "a = 1", "a = 2"), { name: "bash", input: { command: "bun -e \"require('fs').writeFileSync('ran.txt','x')\"" } }, "Edited, but the command was refused."])),
    { name: "workers", input: { jobs: "Too thin\nfix it" } },
    { name: "workers", input: { jobs: ["one", "two", "three", "four", "five"].map((n) => `Job ${n}\nChange the file for part ${n} of the work and check that it still builds.`).join("\n---\n") } },
    "Done.",
  ])]);
  expect(run.code).toBe(0);
  expect(read("a.js")).toBe("export const a = 2;\n");
  expect(existsSync(join(d.project, "ran.txt"))).toBe(false);
  const results = d.model.toolResults();
  expect(results[0]).toContain("1 of its steps were refused, because the user's permission setting asks before them and a worker cannot ask.");
  expect(results[1]).toContain("The prompt of job 1 is too short");
  expect(results[2]).toContain("At most 4 workers at once.");
}, 120_000);
