// However a session in the terminal ends, nothing is lost: what was said and done is saved, what was started is
// stopped, the terminal works as before, and the next start offers to carry on.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listSessions, readSession } from "../../packages/cli/src/session/store.ts";
import { desk } from "../support/keyser.ts";
import { task } from "../support/standin.ts";
import { NO_TERMINAL, inTerminal, session } from "../support/terminal.ts";

const desks: ReturnType<typeof desk>[] = [];
afterEach(() => desks.splice(0).forEach((d) => d.close()));
const sit = () => {
  const d = desk();
  desks.push(d);
  return d;
};

const there = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (what: () => boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end && !what(); ) await Bun.sleep(40);
  return what();
};

/** Work with a server in the background and a long command that will not stop when asked to, each noting its number. */
const long = (d: ReturnType<typeof desk>) => ({
  message: task("tidy up", [
    { name: "bash", input: { command: "echo $$ > server.pid; while :; do sleep 1; done", background: true } },
    { name: "bash", input: { command: "echo one-done" } },
    { name: "bash", input: { command: "trap '' TERM HUP; echo $$ > slow.pid; sleep 300; sleep 300" } },
    { name: "write", input: { path: "rest.txt", content: "the rest" } },
    "All tidy.",
  ]).replaceAll("\n", " "),
  async underway() {
    if (!(await until(() => existsSync(join(d.project, "slow.pid")) && readFileSync(join(d.project, "slow.pid"), "utf8").includes("\n")))) throw new Error("the work did not get going");
    // The guard has its first look at a command a moment after it began.
    await Bun.sleep(700);
    return ["server.pid", "slow.pid"].map((name) => Number(readFileSync(join(d.project, name), "utf8")));
  },
});
const saved = (d: ReturnType<typeof desk>) => listSessions(d.project, { KEYSER_HOME: d.home });
const opened = (d: ReturnType<typeof desk>) => readSession(d.project, saved(d)[0]!.id, { KEYSER_HOME: d.home })!;

const ends = {
  "killed outright": { how: (t: Awaited<ReturnType<typeof session>>) => t.proc.kill("SIGKILL"), code: 137, says: "" },
  "told to stop by the system": { how: (t: Awaited<ReturnType<typeof session>>) => t.proc.kill("SIGTERM"), code: 143, says: "Told to stop. This conversation is saved. To carry on with it: keyser -c" },
  "ended by its window being closed": { how: (t: Awaited<ReturnType<typeof session>>) => t.proc.terminal.close(), code: 129, says: "" },
};
for (const [name, { how, code, says }] of Object.entries(ends)) {
  test.skipIf(NO_TERMINAL)(`a session ${name} in the middle of work leaves nothing running and carries on the next time`, async () => {
    const d = sit();
    const work = long(d);
    const t = await session(d);
    t.type(`${work.message}\r`);
    const started = await work.underway();
    how(t);
    expect(await t.ends()).toBe(code);
    for (const pid of started) expect(await until(() => !there(pid))).toBe(true);
    if (says) expect(t.shown()).toContain(says);

    expect(saved(d)).toMatchObject([{ working: { live: false } }]);
    expect(opened(d).messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant", "tool", "assistant", "tool"]);

    const next = await session(d);
    expect(await next.sees("The last work here was cut off")).toBe(true);
    next.type("\r");
    expect(await next.sees("All tidy.")).toBe(true);
    expect(readFileSync(join(d.project, "rest.txt"), "utf8")).toBe("the rest");
    // Every call the model is shown has a result, or a real provider would have refused the conversation.
    const sent = d.model.requests.at(-1)!.messages;
    expect(sent.flatMap((m) => m.tool_calls ?? [])).toHaveLength(sent.filter((m) => m.role === "tool").length);
    expect(await until(() => saved(d)[0]!.working === undefined)).toBe(true);
    next.type("/quit\r");
    expect(await next.ends()).toBe(0);
    expect(saved(d)).toHaveLength(1);
  }, 60_000);
}

test.skipIf(process.platform === "win32")("a single task killed in the middle can be carried on with, by another single task or in a session", async () => {
  const d = sit();
  const work = long(d);
  const proc = d.spawn(["run", "--model", "lab/m1", "--prompt", work.message]);
  const started = await work.underway();
  proc.kill("SIGKILL");
  await proc.exited;
  for (const pid of started) expect(await until(() => !there(pid))).toBe(true);
  expect(saved(d)).toMatchObject([{ working: { live: false } }]);

  const next = await d.keyser(["-p", "continue", "-c", "--model", "lab/m1"]);
  expect(next).toMatchObject({ code: 0, stdout: "All tidy.\n" });
  expect(readFileSync(join(d.project, "rest.txt"), "utf8")).toBe("the rest");
  expect(saved(d)).toMatchObject([{ title: expect.stringContaining("tidy up") }]);
  expect(saved(d)[0]!.working).toBeUndefined();

  // Work in a copy that is thrown away keeps nothing.
  expect((await d.keyser(["run", "--model", "lab/m1", "--no-save", "--prompt", task("look", ["Seen."])])).stdout).toBe("Seen.\n");
  expect(saved(d)).toHaveLength(1);
}, 60_000);

test.skipIf(NO_TERMINAL)("a fault inside keyser saves the work, gives the terminal back and says where the details are", async () => {
  const d = sit();
  // Put in from outside, since there is no fault to be had on demand.
  const fault = join(d.home, "fault.ts");
  writeFileSync(fault, `import { existsSync } from "node:fs";\nsetInterval(() => { if (existsSync("slow.pid")) setTimeout(() => (undefined as unknown as string[]).length, 900); }, 50);\n`);
  const main = join(import.meta.dir, "..", "..", "packages", "cli", "src", "main.ts");
  const work = long(d);
  // A shell around it, to look at the terminal afterwards the way a person would find it.
  const t = inTerminal(["sh", "-c", `"$@"; echo "left with $?"; stty -a`, "sh", process.execPath, "--preload", fault, main, "--model", "lab/small", "--approvals", "full-auto", "--sandbox", "off"], { cwd: d.project, env: d.env() });
  expect(await t.sees("shift+tab")).toBe(true);
  await Bun.sleep(200);
  t.type(`${work.message}\r`);
  const started = await work.underway();
  await t.ends();
  const last = t.shown().replace(/\s+/g, " ");
  expect(last).toContain("Something went wrong inside keyser, so it stopped. The details are in ");
  expect(last).toContain("This conversation is saved. To carry on with it: keyser -c left with 1");
  expect(last).not.toContain("TypeError");
  expect(last).toMatch(/[^-]icanon/);
  expect(last).toMatch(/[^-]echo /);
  // The cursor is shown again and pasted text is plain again, whatever came before.
  expect(t.raw().lastIndexOf("\x1b[?25h")).toBeGreaterThan(t.raw().lastIndexOf("\x1b[?25l"));
  expect(t.raw().lastIndexOf("\x1b[?2004l")).toBeGreaterThan(t.raw().lastIndexOf("\x1b[?2004h"));
  for (const pid of started) expect(await until(() => !there(pid))).toBe(true);
  const logs = readdirSync(join(d.home, "logs"));
  expect(logs).toHaveLength(1);
  const log = readFileSync(join(d.home, "logs", logs[0]!), "utf8");
  expect(log).toContain("TypeError");
  expect(log).not.toContain("tidy up");
  expect(saved(d)).toMatchObject([{ working: { live: false } }]);
}, 60_000);

test.skipIf(NO_TERMINAL)("Ctrl+C twice while it works keeps the answer so far, and is not taken for a cut-off", async () => {
  const d = sit();
  const work = long(d);
  const t = await session(d);
  t.type(`${work.message}\r`);
  const started = await work.underway();
  t.type("\x03\x03");
  expect(await t.ends()).toBe(0);
  expect(t.shown()).toContain("This conversation is saved. To carry on with it: keyser -c");
  for (const pid of started) expect(await until(() => !there(pid))).toBe(true);
  expect(saved(d)[0]!.working).toBeUndefined();
  expect(opened(d).messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant", "tool", "assistant", "tool"]);
  const next = await session(d);
  expect(next.shown()).not.toContain("cut off");
  next.proc.kill("SIGKILL");
}, 60_000);

test.skipIf(NO_TERMINAL)("typing instead of answering the offer puts the words in the box, and letting work go is remembered", async () => {
  const d = sit();
  const work = long(d);
  const t = await session(d);
  t.type(`${work.message}\r`);
  await work.underway();
  t.proc.kill("SIGKILL");
  await t.ends();

  const typed = await session(d);
  expect(await typed.sees("The last work here was cut off")).toBe(true);
  for (const key of "hello there [[say Hello.]]\r") typed.type(key);
  expect(await typed.sees("Hello.")).toBe(true);
  typed.type("\x04");
  await typed.ends();
  // That conversation is the newest now. Without it the cut-off one is offered again, until it is let go.
  const newest = saved(d)[0]!;
  expect(newest.title).toStartWith("hello there");
  for (const name of readdirSync(join(d.home, "sessions"))) for (const file of readdirSync(join(d.home, "sessions", name))) if (file.startsWith(newest.id)) require("node:fs").rmSync(join(d.home, "sessions", name, file));
  const again = await session(d);
  expect(await again.sees("The last work here was cut off")).toBe(true);
  again.type("\x1b[B\x1b[B");
  await Bun.sleep(100);
  again.type("\r");
  expect(await until(() => saved(d)[0]!.working === undefined)).toBe(true);
  again.type("\x04");
  await again.ends();
  expect(opened(d).messages.length).toBeGreaterThan(4);
}, 60_000);

test("a conversation carried on in two windows becomes two, and neither loses a word", async () => {
  const d = sit();
  const args = ["--plain", "--model", "lab/small", "--sandbox", "off"];
  await d.keyser([...args, "apples"]);
  const start = (more: string[]) => Bun.spawn(d.argv([...args, ...more]), { cwd: d.project, env: d.env(), stdin: "pipe", stdout: "ignore", stderr: "pipe" });
  const [one, two] = [start(["-c"]), start(["-c"])];
  // Both have read it before either writes.
  await Bun.sleep(2500);
  one.stdin.write("bananas\n");
  one.stdin.end();
  await one.exited;
  two.stdin.write("cherries\n");
  two.stdin.end();
  expect(await new Response(two.stderr).text()).toContain("This window now keeps its own copy of it, so nothing is lost in either one.");
  const words = saved(d).map((s) => readSession(d.project, s.id, { KEYSER_HOME: d.home })!.said);
  expect(words.sort()).toEqual([["apples", "bananas"], ["apples", "cherries"]]);
}, 60_000);

test("a folder that cannot be written does not stop the work, and is mentioned once", async () => {
  const d = sit();
  // A file where the folder should be: no system lets anyone write a conversation in there.
  writeFileSync(join(d.home, "sessions"), "");
  const r = await d.keyser(["--plain", "--model", "lab/small", "--sandbox", "off", "--approvals", "full-auto"], `${task("go", [{ name: "write", input: { path: "a.txt", content: "a" } }, { name: "bash", input: { command: "echo fine" } }, "Done."]).replaceAll("\n", " ")}\nmore\n`);
  expect(r.code).toBe(0);
  expect(readFileSync(join(d.project, "a.txt"), "utf8")).toBe("a");
  expect(r.stderr).toContain("Done.");
  expect(r.stderr.split("this conversation is not being saved").length).toBe(2);
  expect(r.stderr).toContain("This conversation could not be saved");
  expect(r.stderr).not.toContain("Continue with");
}, 60_000);

test.skipIf(NO_TERMINAL)("a folder deleted while keyser works in it ends nothing, and started from such a folder it says so", async () => {
  const d = sit();
  const t = await session(d);
  t.type(`${task("go", [{ name: "bash", input: { command: "rm -rf \"$PWD\"; echo gone" } }, { name: "bash", input: { command: "echo more" } }, "Still here."]).replaceAll("\n", " ")}\r`);
  expect(await t.sees("Still here.")).toBe(true);
  t.type("/quit\r");
  expect(await t.ends()).toBe(0);
  expect(saved(d)).toHaveLength(1);

  for (const args of [[], ["run", "--prompt", "hi"]]) {
    const lost = inTerminal(["sh", "-c", 'mkdir lost; cd lost; rmdir ../lost; exec "$@"', "sh", ...d.argv(args)], { cwd: d.home, env: d.env() });
    expect(await lost.ends()).toBe(2);
    expect(lost.shown()).toContain("The folder you are in was deleted or moved.");
  }
}, 60_000);

test.skipIf(NO_TERMINAL)("a list to choose from that is ended from outside gives the terminal its cursor back", async () => {
  const d = sit();
  for (const [signal, code] of [["SIGTERM", 143], ["SIGHUP", 129]] as const) {
    const t = inTerminal(d.argv(["model"]), { cwd: d.project, env: d.env() });
    expect(await t.sees("to move")).toBe(true);
    expect(t.raw()).toContain("\x1b[?25l");
    t.proc.kill(signal);
    expect(await t.ends()).toBe(code);
    await Bun.sleep(100);
    expect(t.raw().lastIndexOf("\x1b[?25h")).toBeGreaterThan(t.raw().lastIndexOf("\x1b[?25l"));
    // Pasted text is no longer wrapped in codes either.
    expect(t.raw().lastIndexOf("\x1b[?2004l")).toBeGreaterThan(t.raw().lastIndexOf("\x1b[?2004h"));
  }
}, 60_000);
