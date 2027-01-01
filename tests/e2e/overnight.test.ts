// `keyser overnight` with things going wrong on purpose: the provider failing, refusing for lack of quota and
// dropping the connection, a task that hangs, the program being killed half-way, and a budget running out.
// Waits that are minutes in real use are milliseconds here (KEYSER_OVERNIGHT_UNIT_MS).
import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import profile from "../../profiles/models/openai-compatible.json" with { type: "json" };
import { nights } from "../../packages/cli/src/commands/overnight.ts";
import { desk } from "../support/keyser.ts";
import { task, type Request } from "../support/standin.ts";

let d: ReturnType<typeof desk>;
afterEach(() => d?.close());

const FAST = { KEYSER_OVERNIGHT_UNIT_MS: "2", KEYSER_BACKOFF_MS: "2" };
/** One item of a task file: the words, with the stand-in's script as indented lines under them. */
const item = (words: string, steps: Parameters<typeof task>[1]) => `- ${task(words, steps).split("\n").join("\n  ")}\n`;
const about = (request: Request, words: string) => JSON.stringify(request.messages).includes(words);
const results = (request: Request) => request.messages.filter((m) => m.role === "tool").length;
const state = () => nights(d.project, d.home)[0]!.night;
// Where no sandbox holds the network (Windows), the default setting asks before each command, so a night refuses
// them. These journeys are about what happens when commands do run.
const RUN_COMMANDS = process.platform === "win32" ? ["--approvals", "full-auto"] : [];
const SLEEP = { name: "bash", input: { command: 'bun -e "await Bun.sleep(600000)"' } };

async function start() {
  d = desk();
  expect((await d.keyser(["config", "set", "model", "lab/small"])).code).toBe(0);
}

test("a night with failures: tasks are retried, waited for or given up on, and the report says which", async () => {
  await start();
  d.file("price.js", "export const total = (items) => items.reduce((s, i) => s + i.price, 0);\n");
  d.file("check.js", "import { total } from './price.js';\nif (total([{ price: 2, qty: 3 }]) !== 6) { console.error('total is wrong'); process.exit(1); }\nconsole.log('ok');\n");
  d.file("tasks.md", [
    "# Tonight\n",
    item("FIRST total() ignores the quantity", [{ name: "bash", input: { command: "bun check.js" } }, { name: "edit", input: { path: "price.js", old: "s + i.price", new: "s + i.price * i.qty" } }, { name: "bash", input: { command: "bun check.js" } }, "Fixed."]),
    item("SECOND write the notes", [{ name: "write", input: { path: "notes.txt", content: "notes\n" } }, { name: "bash", input: { command: "bun check.js" } }, "Written."]),
    item("THIRD say hello", ["Hello."]),
    "- [x] FOURTH was done yesterday\n",
    item("FIFTH tidy up", [{ name: "write", input: { path: "tidy.txt", content: "tidy\n" } }, "Tidied."]),
    item("SIXTH never ends", [{ name: "write", input: { path: "half-done.txt", content: "half\n" } }, SLEEP, "Done."]),
    item("SEVENTH write the changelog", [{ name: "write", input: { path: "CHANGES.txt", content: "changes\n" } }, "Written."]),
  ].join(""));
  const failed = { second: 0, third: 0, fifth: 0 };
  d.model.control.fault = (request) => {
    // The provider goes down in the middle of the second task, for longer than one run keeps trying.
    if (about(request, "SECOND") && results(request) === 1 && state().tasks[1]!.tries < 2) return failed.second++, { status: 503 };
    // It refuses the third task for lack of quota, again for longer than one run waits.
    if (about(request, "THIRD") && state().tasks[2]!.tries < 2) return failed.third++, { status: 429, body: "rate limit reached for this hour" };
    // The connection drops once at the start of the fifth.
    if (about(request, "FIFTH") && failed.fifth < 1) return failed.fifth++, "drop";
    return undefined;
  };
  const run = await d.keyser(["overnight", "tasks.md", "--task-timeout", "8s", ...RUN_COMMANDS], undefined, FAST);
  const tasks = state().tasks;
  expect(tasks.map((t) => `${t.n} ${t.outcome}${t.result ? ` ${t.result}` : ""} x${t.tries}`)).toEqual([
    "1 done fail-first x1",
    "2 done proved x2",
    "3 done x2",
    "4 done unverified x1",
    "5 stuck x1",
    "6 done unverified x1",
  ]);
  // Not everything finished, and the exit code says so.
  expect(run.code).toBe(1);
  // Each run asked many times over before it gave up, and one drop cost the fifth task nothing.
  expect(failed.second).toBeGreaterThan(8);
  expect(failed.third).toBeGreaterThan(8);
  expect(failed.fifth).toBe(1);
  expect(run.stderr).toContain("Its changes were put back. Trying again in 15s.");
  expect(run.stderr).toContain("The provider says not now");
  expect(run.stderr).toContain("Waiting 5m");
  // The second try of the second task started from a clean folder and a new conversation.
  const secondTries = d.model.requests.filter((r) => about(r, "SECOND") && results(r) === 0);
  expect(secondTries.length).toBe(2);
  // What finished is in the folder. What hung left nothing behind, and the task after it still ran.
  expect(readFileSync(join(d.project, "price.js"), "utf8")).toContain("i.price * i.qty");
  expect(existsSync(join(d.project, "notes.txt"))).toBe(true);
  expect(existsSync(join(d.project, "tidy.txt"))).toBe(true);
  expect(existsSync(join(d.project, "half-done.txt"))).toBe(false);
  expect(existsSync(join(d.project, "CHANGES.txt"))).toBe(true);
  expect(tasks[4]!.why).toContain("still going after 8s");

  expect(run.stderr).toContain("Overnight report: 5 of 6 tasks finished, 2 with proof.");
  const report = await d.keyser(["overnight", "status"]);
  expect(report.code).toBe(1);
  expect(report.stdout).toContain("| 1 | FIRST total() ignores the quantity | done | PROVED, test first | 1 |");
  expect(report.stdout).toContain("| 5 | SIXTH never ends | stuck |");
  expect(report.stdout).toContain("Before the change: **failed**");
  expect(report.stdout).toContain("Its changes were put back, so the folder holds nothing from this task.");
  expect(report.stdout).not.toContain("FOURTH");
}, 120_000);

test("a step the permission setting would ask about is refused, not taken", async () => {
  await start();
  d.file("app.js", "let a = 1;\n");
  // With asking before every change, an edit waits for a yes that nobody is there to give.
  const asked = await d.keyser(["overnight", "--approvals", "ask", "-t", task("ASK change a to 2", [{ name: "edit", input: { path: "app.js", old: "a = 1", new: "a = 2" } }, "I could not change it."])], undefined, FAST);
  expect(asked.code).toBe(0);
  expect(readFileSync(join(d.project, "app.js"), "utf8")).toBe("let a = 1;\n");
  expect(d.model.toolResults()[0]).toContain("Nobody is here to answer");
  expect(state().tasks[0]).toMatchObject({ outcome: "done", changes: [] });

  // With no sandbox to hold commands, the default setting edits freely and asks before each command.
  const free = await d.keyser(["overnight", "--new", "--sandbox", "off", "-t", task("FREE change a to 3", [{ name: "edit", input: { path: "app.js", old: "a = 1", new: "a = 3" } }, { name: "bash", input: { command: "bun -e \"require('fs').writeFileSync('ran.txt','x')\"" } }, "Changed."])], undefined, FAST);
  expect(free.code).toBe(0);
  expect(readFileSync(join(d.project, "app.js"), "utf8")).toBe("let a = 3;\n");
  expect(existsSync(join(d.project, "ran.txt"))).toBe(false);
  expect(d.model.toolResults()[1]).toContain("Nobody is here to answer");
  // The person is told, with the way to let commands run.
  expect(state().tasks[0]!.refused).toBe(1);
  expect(free.stderr).toContain("1 step was not taken, because your permission setting asks before it and nobody was there to answer.");
  expect(free.stderr).toContain("--approvals full-auto");
  expect((await d.keyser(["overnight", "status"])).stdout).toContain("1 step was not taken");
}, 60_000);

test("killed half-way, as by a restart: running it again puts the half-done task back and carries on", async () => {
  await start();
  const gate = join(d.home, "go");
  d.file("wait.js", `const { existsSync, writeFileSync } = require("fs");\nwriteFileSync("waiting.txt", "");\nif (!existsSync(${JSON.stringify(gate)})) await Bun.sleep(600000);\nconsole.log("ok");\n`);
  d.file("tasks.md", [
    item("ONE write a", [{ name: "write", input: { path: "a.txt", content: "a\n" } }, "Done."]),
    item("TWO write b slowly", [{ name: "write", input: { path: "b-half.txt", content: "half\n" } }, { name: "bash", input: { command: "bun wait.js" } }, { name: "write", input: { path: "b.txt", content: "b\n" } }, "Done."]),
    item("THREE write c", [{ name: "write", input: { path: "c.txt", content: "c\n" } }, "Done."]),
  ].join(""));
  const first = d.spawn(["overnight", "tasks.md", ...RUN_COMMANDS], FAST);
  // Wait until the second task is inside its long command, then pull the plug.
  for (let i = 0; i < 600 && !existsSync(join(d.project, "waiting.txt")); i++) await Bun.sleep(50);
  expect(existsSync(join(d.project, "b-half.txt"))).toBe(true);
  first.kill("SIGKILL");
  await first.exited;
  expect(state().tasks.map((t) => t.outcome)).toEqual(["done", "running", "pending"]);
  expect(state().ended).toBeUndefined();

  writeFileSync(gate, "");
  const before = d.model.requests.length;
  const second = await d.keyser(["overnight"], undefined, FAST);
  expect(second.stderr).toContain("Carrying on with the run started");
  expect(second.stderr).toContain("Task 2 was cut off part-way. Its changes were put back and it will start again.");
  expect(second.code).toBe(0);
  expect(state().tasks.map((t) => `${t.outcome} x${t.tries}`)).toEqual(["done x1", "done x2", "done x1"]);
  // The first task was not done twice, and the second began again from nothing.
  expect(d.model.requests.slice(before).some((r) => about(r, "ONE"))).toBe(false);
  expect(results(d.model.requests[before]!)).toBe(0);
  for (const name of ["a.txt", "b.txt", "c.txt", "b-half.txt", "waiting.txt"]) expect(existsSync(join(d.project, name))).toBe(true);
  expect(state().ended).toBeDefined();
  // Nothing is left to carry on with.
  expect((await d.keyser(["overnight"], undefined, FAST)).stderr).toContain("Give the tasks");
}, 120_000);

test("the budget for the night is kept: a task that would pass it is stopped and put back, and the rest are not started", async () => {
  await start();
  // A model whose price is known: one dollar for each call the stand-in answers.
  d.file("priced.json", JSON.stringify({ ...profile, price: { input: 1000, output: 0 } }));
  const two = (name: string) => task(`${name} write ${name}.txt`, [{ name: "write", input: { path: `${name}.txt`, content: "x\n" } }, "Done."]);
  const run = await d.keyser(["overnight", "--budget", "5", "--profile", "priced.json", "-t", two("ONE"), "-t", two("TWO"), "-t", two("THREE"), "-t", two("FOUR")], undefined, FAST);
  expect(run.code).toBe(1);
  const night = state();
  expect(night.tasks.map((t) => `${t.outcome} $${t.costUsd}`)).toEqual(["done $3", "over budget $2", "not started $0", "not started $0"]);
  expect(night.tasks.reduce((sum, t) => sum + t.costUsd, 0)).toBeLessThanOrEqual(5);
  expect(night.stopped).toContain("budget of $5.00 was used up");
  expect(existsSync(join(d.project, "ONE.txt"))).toBe(true);
  expect(existsSync(join(d.project, "TWO.txt"))).toBe(false);
  expect(run.stderr).toContain("Stopped early: the budget of $5.00 was used up.");

  // With a model whose price is not known, a budget cannot be kept, so the night stops instead of spending uncounted.
  const blind = await d.keyser(["overnight", "--new", "--budget", "5", "-t", two("FIVE"), "-t", two("SIX")], undefined, FAST);
  expect(blind.code).toBe(1);
  expect(state().tasks.map((t) => t.outcome)).toEqual(["done", "not started"]);
  expect(blind.stderr).toContain("the price of this model is not known, so the budget cannot be kept");
}, 60_000);

test.skipIf(process.platform === "win32")("closing the terminal does not end the night, and it can be stopped from another one", async () => {
  await start();
  d.file("wait.js", `require("fs").writeFileSync("waiting.txt", "");\nawait Bun.sleep(600000);\n`);
  d.file("tasks.md", item("ONE write slowly", [{ name: "write", input: { path: "half.txt", content: "half\n" } }, { name: "bash", input: { command: "bun wait.js" } }, "Done."]) + item("TWO write b", [{ name: "write", input: { path: "b.txt", content: "b\n" } }, "Done."]));
  expect((await d.keyser(["overnight", "stop"])).stderr).toContain("No overnight run is going on in this folder.");
  const night = d.spawn(["overnight", "tasks.md", ...RUN_COMMANDS], FAST);
  for (let i = 0; i < 600 && !existsSync(join(d.project, "waiting.txt")); i++) await Bun.sleep(50);
  night.kill("SIGHUP");
  await Bun.sleep(500);
  expect(night.exitCode).toBeNull();

  const stop = await d.keyser(["overnight", "stop"]);
  expect(stop.stderr).toContain("Stopped. Run `keyser overnight` here to carry on with the rest.");
  expect(stop.code).toBe(0);
  await night.exited;
  expect(state().ended).toBeUndefined();
  expect(state().tasks.map((t) => t.outcome)).toEqual(["pending", "pending"]);
  expect(existsSync(join(d.project, "half.txt"))).toBe(false);
}, 120_000);

test.skipIf(process.platform === "win32")("stopping ends what a killed list had started, and never another program that was given its number", async () => {
  await start();
  d.file("tasks.md", item("ONE takes long", [{ name: "write", input: { path: "half.txt", content: "half\n" } }, SLEEP, "Done."]));
  const first = d.spawn(["overnight", "tasks.md", ...RUN_COMMANDS], FAST);
  for (let i = 0; i < 600 && !existsSync(join(d.project, "half.txt")); i++) await Bun.sleep(50);
  const again = await d.keyser(["overnight", "--new", "-t", "two"], undefined, FAST);
  expect(again.stderr).toContain("already working in this folder");
  first.kill("SIGKILL");
  await first.exited;
  const child = state().tasks[0]!.pid!;
  expect(() => process.kill(child, 0)).not.toThrow();
  expect((await d.keyser(["overnight", "status"])).stdout).toContain("It was cut off. What it has changed so far is in the folder");
  const stop = await d.keyser(["overnight", "stop"]);
  expect(stop.stderr).toContain("Stopped. What the task had changed so far is still in the folder");
  await expect(async () => { for (;;) { process.kill(child, 0); await Bun.sleep(20); } }).toThrow();

  // The number now belongs to something else.
  const other = spawn("sleep", ["60"], { stdio: "ignore" });
  const file = join(nights(d.project, d.home)[0]!.dir, "state.json");
  const night = state();
  writeFileSync(file, JSON.stringify({ ...night, pid: other.pid, tasks: night.tasks.map((t) => ({ ...t, pid: other.pid })) }));
  expect((await d.keyser(["overnight", "stop"])).stderr).toContain("No overnight run is going on");
  expect(other.exitCode ?? other.signalCode).toBeNull();
  // A night of a folder whose path comes to the same name is not this folder's.
  writeFileSync(file, JSON.stringify({ ...night, cwd: `${d.project}-other` }));
  expect(nights(d.project, d.home)).toHaveLength(0);
  other.kill();
}, 60_000);
