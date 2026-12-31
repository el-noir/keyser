// Measures what keyser itself adds to each step of a conversation, apart from the model. A stand-in model answers
// at once, so every millisecond here is keyser's own: starting, recording the folder, running tools, the finish check.
//
//   bun scripts/measure-latency.ts                 the whole table, on this machine
//   bun scripts/measure-latency.ts --trace <dir>   where the time went in a real session (a folder under ~/.keyser/traces)
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { app } from "../tests/support/app.ts";
import { desk } from "../tests/support/keyser.ts";
import { task } from "../tests/support/standin.ts";

const ms = (n: number) => `${n.toFixed(0).padStart(7)} ms`;

/** A real session's trace: how long the model took, how long the tools took, and what is left over. */
function trace(dir: string): void {
  const events = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
  const at = (e: Record<string, any>) => Date.parse(e.t);
  let model = 0, tools = 0, calls = 0, steps = 0, wall = 0, start: number | undefined, seen = new Set<string>();
  const slow: string[] = [];
  for (const e of events) {
    if (e.type === "user" && !e.steering && !e.gate && start === undefined) start = at(e);
    if (e.type === "model") {
      model += e.ms;
      calls++;
      slow.push(`${ms(e.ms)}  model call ${e.turn}: ${e.usage.output} tokens out, ${e.usage.cacheRead} read from cache of ${e.usage.input + e.usage.cacheRead + e.usage.cacheWrite} in${e.tool_calls?.length ? `, then ${e.tool_calls.map((c: any) => c.name).join(", ")}` : ""}`);
    }
    if (e.type === "tool" && !seen.has(`${e.turn}`)) {
      seen.add(`${e.turn}`);
      tools += e.batch_ms;
      steps++;
      if (e.batch_ms > 1000) slow.push(`${ms(e.batch_ms)}  tools after model call ${e.turn} (${e.name})`);
    }
    if (e.type === "gate" && !e.pass) slow.push(`           finish check sent the agent back: ${e.reason}`);
    if (e.type === "end" && start !== undefined) {
      wall += at(e) - start;
      start = undefined;
    }
  }
  console.log(`${dir}\n${ms(wall)}  from each message to its end, in all\n${ms(model)}  waiting for the model (${calls} calls)\n${ms(tools)}  running tools (${steps} steps)\n${ms(wall - model - tools)}  everything else: keyser's own work and waiting for answers to its questions\n`);
  for (const line of slow) console.log(line);
}

/** One command, started the way keyser starts its helpers, best of three. */
function spawned(what: string, command: string, args: string[]): void {
  const times = [1, 2, 3].map(() => {
    const t = performance.now();
    const r = spawnSync(command, args, { stdio: "ignore", windowsHide: true, timeout: 60_000 });
    return r.error ? NaN : performance.now() - t;
  });
  console.log(`${ms(Math.min(...times))}  ${what}`);
}

async function session(name: string, flags: string[]): Promise<void> {
  const d = desk();
  const repo = join(import.meta.dir, "..");
  // A project of a few hundred files: this repository's own source.
  for (const dir of ["packages", "apps", "docs", "tests", "scripts"]) cpSync(join(repo, dir), join(d.project, dir), { recursive: true, filter: (s) => !s.includes("node_modules") && !s.includes(`${join("apps", "desktop", "out")}`) && !s.includes(`${join("apps", "desktop", "dist")}`) });
  d.file("a.txt", "one\n");
  const folder = realpathSync.native(d.project);
  console.log(`\n${name}: keyser serve chat ${flags.join(" ")}`);
  let last = performance.now();
  const mark = (what: string) => {
    const now = performance.now();
    console.log(`${ms(now - last)}  ${what}`);
    last = now;
  };
  const a = app(d, ["chat", "--cwd", folder, "--model", "lab/small", "--approvals", "full-auto", ...flags]);
  const ready = await a.next("ready");
  mark(`start to ready (${ready.state.safety})`);
  const turn = async (what: string, steps: Parameters<typeof task>[1]) => {
    const before = d.model.requests.length;
    const seen = a.events.length;
    const sent = performance.now();
    await a.call("send", { text: task(what, steps) });
    // The first thing a person sees of the answer: its first words, or the first step it takes.
    let first = 0;
    while (!first) {
      if (a.events.slice(seen).some((e) => e.type === "delta" || (e.type === "item" && e.item.kind === "step"))) first = performance.now() - sent;
      else await Bun.sleep(2);
    }
    await a.next("idle");
    mark(`${what} (${d.model.requests.length - before} model calls, first sign after ${first.toFixed(0)} ms)`);
  };
  const echo = (n: number) => ({ name: "bash", input: { command: `echo ${n}` } });
  await turn("first message, answer only", ["Hi."]);
  await turn("second message, answer only", ["Hi."]);
  await turn("read one file", [{ name: "read", input: { path: "a.txt" } }, "Read."]);
  await turn("search the project", [{ name: "search", input: { pattern: "measure-latency" } }, "Found."]);
  await turn("edit one file", [{ name: "edit", input: { path: "a.txt", old: "one", new: "two" } }, "Edited."]);
  await turn("run one command", [echo(1), "Ran."]);
  await turn("run five commands", [echo(1), echo(2), echo(3), echo(4), echo(5), "Ran."]);
  await turn("edit, then run a command", [{ name: "edit", input: { path: "a.txt", old: "two", new: "three" } }, echo(6), "Done."]);
  await a.close();
  mark("close");
  // The first message again, step by step, from the session's own trace.
  const traces = join(d.home, "traces");
  const file = readdirSync(traces).map((name) => join(traces, name, "events.jsonl")).find((path) => existsSync(path));
  const events = file ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>) : [];
  const from = events.findIndex((e) => e.type === "user");
  const to = events.findIndex((e) => e.type === "end");
  if (from >= 0) console.log(`    first message in the trace: ${events.slice(from, to + 1).map((e) => `${e.type}${e.ms === undefined ? "" : ` (${e.ms} ms)`} at ${Date.parse(e.t) - Date.parse(events[from]!.t)}`).join(", ")}`);
  d.close();
}

const args = process.argv.slice(2);
if (args[0] === "--trace") {
  if (!args[1] || !existsSync(join(args[1], "events.jsonl"))) throw new Error("Give the folder of one session, which holds events.jsonl.");
  trace(args[1]);
} else {
  console.log(`${process.platform} ${process.arch}, bun ${Bun.version}\n\nStarting one program:`);
  spawned("git --version", "git", ["--version"]);
  spawned("bun --version", process.execPath, ["--version"]);
  spawned("keyser --version, from source", process.execPath, [join(import.meta.dir, "..", "packages", "cli", "src", "main.ts"), "--version"]);
  if (process.env.KEYSER_PROGRAM) spawned("keyser --version, the built program", process.env.KEYSER_PROGRAM, ["--version"]);
  if (process.platform === "win32") {
    spawned("powershell, one echo", "powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "echo 1"]);
    spawned("Git Bash, one echo", "bash.exe", ["-c", "echo 1"]);
  } else spawned("bash, one echo", "bash", ["-c", "echo 1"]);
  await session("As the app starts it", []);
  await session("Without the sandbox", ["--sandbox", "off"]);
  await session("Without the sandbox and the finish check", ["--sandbox", "off", "--no-gate"]);
}
