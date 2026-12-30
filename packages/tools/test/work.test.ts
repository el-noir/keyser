import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultShell } from "@agent-harness/core/shell.ts";
import { shellTool } from "@agent-harness/core/tools/bash.ts";
import type { ToolContext } from "@agent-harness/core/tools/types.ts";
import { askTool, parseOptions } from "../src/ask.ts";
import { JobManager, jobTool } from "../src/jobs.ts";
import { parseTodos, todoTool, type TodoItem } from "../src/todo.ts";

const dirs: string[] = [];
const managers: JobManager[] = [];
// On Windows a folder stays locked for a moment after the programs working in it are stopped.
function remove(dir: string): void {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      Bun.sleepSync(100);
    }
  }
}
afterEach(() => {
  for (const m of managers.splice(0)) m.stopAll();
  for (const d of dirs.splice(0)) remove(d);
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "ah-jobs-"));
  dirs.push(dir);
  const jobs = new JobManager(join(dir, "logs"));
  managers.push(jobs);
  const ctx = { cwd: dir, sandbox: { kind: "none" }, signal: new AbortController().signal } as unknown as ToolContext;
  return { jobs, ctx, bash: shellTool(defaultShell(), jobs), job: jobTool(jobs) };
}
const text = async (out: ReturnType<ReturnType<typeof askTool>["run"]>) => {
  const r = await out;
  return typeof r === "string" ? r : r.text;
};
// A command that prints, keeps running, and works in every shell the agent uses.
const server = `bun -e "console.log('listening'); setInterval(() => {}, 1000)"`;

test("a background command returns at once, and job reads only what is new", async () => {
  const { bash, job, jobs, ctx } = setup();
  const started = Date.now();
  expect(await text(bash.run({ command: server, background: true }, ctx))).toContain("Started in the background as job1");
  expect(Date.now() - started).toBeLessThan(3000);
  const first = await text(job.run({ action: "output", id: "job1", wait_sec: 20 }, ctx));
  expect(first).toContain("[job1: running");
  expect(first).toContain("listening");
  expect(await text(job.run({ action: "output", id: "job1" }, ctx))).toContain("(no new output yet)");
  expect(await text(job.run({ action: "list" }, ctx))).toContain("job1  running");
  expect(await text(job.run({ action: "stop", id: "job1" }, ctx))).toBe("Stopped job1.");
  expect(jobs.running).toBe(0);
  expect(await text(job.run({ action: "list" }, ctx))).toContain("job1  stopped");
}, 40_000);

test("a job that ends reports its exit code and the rest of its output", async () => {
  const { bash, job, ctx } = setup();
  await bash.run({ command: `bun -e "console.log('built'); process.exit(3)"`, background: true }, ctx);
  let out = "";
  for (let i = 0; i < 20 && !out.includes("exited"); i++) out += await text(job.run({ action: "output", id: "job1", wait_sec: 5 }, ctx));
  expect(out).toContain("built");
  expect(out).toContain("[job1: exited with code 3]");
  expect(await text(job.run({ action: "stop", id: "job1" }, ctx))).toContain("had already ended");
}, 40_000);

test("job explains a wrong id or action, and ending the session stops what is running", async () => {
  const { bash, job, jobs, ctx } = setup();
  await expect(job.run({ action: "output", id: "job9" }, ctx)).rejects.toThrow("No background job has been started");
  await expect(job.run({ action: "restart", id: "job1" }, ctx)).rejects.toThrow('action must be "output", "stop" or "list"');
  await bash.run({ command: server, background: true }, ctx);
  await expect(job.run({ action: "output", id: "job9" }, ctx)).rejects.toThrow("Jobs: job1");
  expect(jobs.running).toBe(1);
  jobs.stopAll();
  for (let i = 0; i < 50 && jobs.running; i++) await Bun.sleep(100);
  expect(jobs.running).toBe(0);
}, 40_000);

test("bash offers background only when the session can keep jobs", () => {
  expect(Object.keys(shellTool(defaultShell()).spec.schema.properties)).not.toContain("background");
  expect(Object.keys(shellTool(defaultShell(), new JobManager("unused")).spec.schema.properties)).toContain("background");
});

test("ask hands the question and choices to the user and returns their words", async () => {
  const seen: unknown[] = [];
  const ask = askTool(async (question, options) => { seen.push(question, options); return " Postgres "; });
  const ctx = {} as ToolContext;
  expect(await text(ask.run({ question: "Which database?", options: "1. Postgres\n- SQLite\n" }, ctx))).toBe("The user answered: Postgres");
  expect(seen).toEqual(["Which database?", ["Postgres", "SQLite"]]);
  expect(await text(askTool(async () => undefined).run({ question: "Which?", options: "a\nb" }, ctx))).toContain("closed the question without answering");
  await expect(ask.run({ question: "Which?", options: "only one" }, ctx)).rejects.toThrow("two to four options");
  expect(parseOptions("• a\n\n2) b")).toEqual(["a", "b"]);
});

test("todo keeps the whole list, tells the model what is next, and refuses marks it does not know", async () => {
  let shown: TodoItem[] = [];
  const todo = todoTool((items) => { shown = items; });
  const ctx = {} as ToolContext;
  expect(await text(todo.run({ items: "[x] Read the code\n- [~] Add the route\n[ ] Test it" }, ctx))).toBe("List saved: 1 of 3 done. In progress: Add the route");
  expect(shown).toEqual([{ text: "Read the code", status: "done" }, { text: "Add the route", status: "doing" }, { text: "Test it", status: "todo" }]);
  expect(await text(todo.run({ items: "[x] a\n[x] b" }, ctx))).toBe("List saved: 2 of 2 done. Every step is done.");
  expect(await text(todo.run({ items: "[x] a\n[ ] b" }, ctx))).toBe("List saved: 1 of 2 done. Next: b");
  await expect(todo.run({ items: "just words" }, ctx)).rejects.toThrow("No steps were found");
  expect(() => parseTodos("[?] a")).toThrow("is not a mark");
});
