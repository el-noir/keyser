import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeDir } from "../../core/test/helpers.ts";
import { defaultShell } from "@agent-harness/core/sandbox/shell.ts";
import { shellTool } from "@agent-harness/core/tools/bash.ts";
import type { ToolContext } from "@agent-harness/core/tools/types.ts";
import { askTool, parseOptions } from "../src/ask.ts";
import { Guard } from "../src/guard.ts";
import { JobManager, jobTool } from "../src/jobs.ts";
import { parseTodos, todoTool, type TodoItem } from "../src/todo.ts";

const dirs: string[] = [];
const managers: JobManager[] = [];
afterEach(() => {
  for (const m of managers.splice(0)) m.stopAll();
  for (const d of dirs.splice(0)) removeDir(d);
});
function setup(maxLog?: number) {
  const dir = mkdtempSync(join(tmpdir(), "keyser-jobs-"));
  dirs.push(dir);
  const jobs = new JobManager(join(dir, "logs"), undefined, undefined, maxLog);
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

test("a job that never stops printing is stopped before it fills the disk, and the agent is told why", async () => {
  const { bash, job, jobs, ctx } = setup(2_000_000);
  await bash.run({ command: `bun -e "for (;;) process.stdout.write('Continue? [y/n] '.repeat(1000))"`, background: true }, ctx);
  for (let i = 0; i < 100 && jobs.running; i++) await Bun.sleep(100);
  expect(jobs.running).toBe(0);
  expect(await text(job.run({ action: "list" }, ctx))).toContain("job1  stopped, because it printed more than 2 MB");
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

const posix = process.platform !== "win32";
const there = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Waits for a number to be written to a file, such as a program's own process number. */
async function numberIn(file: string): Promise<number> {
  for (let i = 0; i < 100 && !(existsSync(file) && readFileSync(file, "utf8").includes("\n")); i++) await Bun.sleep(50);
  return Number(readFileSync(file, "utf8"));
}
const gone = async (pid: number) => {
  for (let i = 0; i < 60 && there(pid); i++) await Bun.sleep(50);
  return !there(pid);
};

test.skipIf(!posix)("programs a job leaves behind are still the job's: they show, and they stop with it or with the session", async () => {
  const { bash, job, jobs, ctx } = setup();
  const leave = (file: string) => bash.run({ command: `sleep 300 & echo $! > ${file}`, background: true }, ctx);
  await leave("one");
  const one = await numberIn(join(ctx.cwd, "one"));
  let out = "";
  for (let i = 0; i < 20 && !out.includes("exited"); i++) out = await text(job.run({ action: "output", id: "job1", wait_sec: 1 }, ctx));
  expect(out).toContain("[job1: exited with code 0, and left programs running that stop with the job]");
  expect(await text(job.run({ action: "stop", id: "job1" }, ctx))).toBe("Stopped job1.");
  expect(await gone(one)).toBe(true);
  await leave("two");
  const two = await numberIn(join(ctx.cwd, "two"));
  await Bun.sleep(300);
  expect(there(two)).toBe(true);
  jobs.stopAll();
  expect(await gone(two)).toBe(true);
}, 40_000);

test.skipIf(!posix)("when keyser is killed outright, its background jobs and the command it was running go with it", async () => {
  const { ctx } = setup();
  // A program that does what a session does: one job, one command in the middle, one command that is over.
  const script = join(ctx.cwd, "session.ts");
  writeFileSync(script, `
    import { spawn } from "node:child_process";
    import { Guard } from ${JSON.stringify(join(import.meta.dir, "..", "src", "guard.ts"))};
    import { JobManager } from ${JSON.stringify(join(import.meta.dir, "..", "src", "jobs.ts"))};
    import { defaultShell } from ${JSON.stringify(Bun.resolveSync("@agent-harness/core/sandbox/shell.ts", import.meta.dir))};
    const guard = new Guard(50);
    new JobManager("logs", undefined, guard).start("echo $$ > job; trap '' TERM HUP; while :; do sleep 1; done", { cwd: process.cwd(), shell: defaultShell() });
    const earlier = spawn("bash", ["-c", "echo $$ > earlier; exec sleep 300"], { detached: true, stdio: "ignore" });
    setTimeout(() => {
      guard.commandBegan();
      spawn("bash", ["-c", "echo $$ > command; sleep 300; true"], { detached: true, stdio: "ignore" });
    }, 200);
    setInterval(() => {}, 1000);
  `);
  const session = Bun.spawn([process.execPath, script], { cwd: ctx.cwd, stdout: "ignore", stderr: "inherit" });
  const [job, command, earlier] = [await numberIn(join(ctx.cwd, "job")), await numberIn(join(ctx.cwd, "command")), await numberIn(join(ctx.cwd, "earlier"))];
  await Bun.sleep(1000);
  expect([there(job), there(command)]).toEqual([true, true]);
  session.kill("SIGKILL");
  await session.exited;
  try {
    expect(await gone(job)).toBe(true);
    expect(await gone(command)).toBe(true);
    // What was there before the command began is not the command's, such as a browser opened for a sign-in.
    expect(there(earlier)).toBe(true);
  } finally {
    process.kill(earlier, "SIGKILL");
  }
}, 40_000);

test.skipIf(!posix)("the guard lets go of what has ended by itself", async () => {
  const { ctx } = setup();
  const script = join(ctx.cwd, "drop.ts");
  writeFileSync(script, `
    import { spawn } from "node:child_process";
    import { Guard } from ${JSON.stringify(join(import.meta.dir, "..", "src", "guard.ts"))};
    const guard = new Guard();
    for (const name of ["a", "kept", "b"]) {
      const child = spawn("bash", ["-c", "echo $$ > " + name + "; exec sleep 300"], { detached: true, stdio: "ignore" });
      guard.add(child.pid!);
      if (name === "kept") guard.drop(child.pid!);
    }
    setTimeout(() => process.kill(process.pid, "SIGKILL"), 500);
  `);
  const session = Bun.spawn([process.execPath, script], { cwd: ctx.cwd, stdout: "ignore", stderr: "inherit" });
  await session.exited;
  const [a, kept, b] = [await numberIn(join(ctx.cwd, "a")), await numberIn(join(ctx.cwd, "kept")), await numberIn(join(ctx.cwd, "b"))];
  expect([await gone(a), await gone(b)]).toEqual([true, true]);
  expect(there(kept)).toBe(true);
  process.kill(kept, "SIGKILL");
}, 20_000);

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
