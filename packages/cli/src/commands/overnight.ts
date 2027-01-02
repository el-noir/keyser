// `keyser overnight`: a list of tasks worked through with nobody watching. Each task is one `keyser run` of its own,
// started from a recording of the folder, so a task that fails, hangs or runs out of money is put back and leaves
// nothing behind. Everything is written to a state file after every step: a run that was cut off by a restart is
// picked up where it stopped by running the command again.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import { selfCommand } from "@agent-harness/security/bridge.ts";
import { SnapshotStore, type Change } from "@agent-harness/tools/snapshots.ts";
import { loadSettings } from "../config/settings.ts";
import { buildReceipt, readTrace, receiptMarkdown, saveReceipt, type Receipt } from "../proof/receipt.ts";
import { sessionsDir } from "../session/store.ts";
import { UsageError } from "../io/usage.ts";

export type Outcome = "pending" | "running" | "done" | "not kept" | "failed" | "stuck" | "over budget" | "out of steps" | "not started";

export interface NightTask {
  n: number;
  title: string;
  text: string;
  outcome: Outcome;
  /** Why it ended the way it did, when that is not "it finished". */
  why?: string;
  /** How many times it was started. */
  tries: number;
  costUsd: number;
  /** False once any try ran on a model whose price is not known. */
  priced: boolean;
  seconds: number;
  /** "fail-first", "proved" or "unverified", from the receipt of the try that was kept. */
  result?: Receipt["result"];
  changes: Change[];
  /** The trace of the last try. */
  traceDir?: string;
  /** The recording of the folder taken before the try that is running, to go back to. */
  before?: number;
  /** Steps that were not taken in the last try because the permission setting asks before them. */
  refused?: number;
  /** The process of the try that is running. */
  pid?: number;
}

export interface Night {
  id: string;
  cwd: string;
  started: string;
  ended?: string;
  /** The process working on it, so two cannot work on the same list. */
  pid?: number;
  /** Why the whole night stopped early, if it did. */
  stopped?: string;
  options: NightOptions;
  tasks: NightTask[];
}

export interface NightOptions {
  budgetUsd?: number;
  taskBudgetUsd?: number;
  taskTimeoutMs: number;
  retries: number;
  maxWaitMs: number;
  onlyProved: boolean;
  /** Flags handed on to every `keyser run`. */
  pass: string[];
}

/**
 * Splits a task file into tasks. A Markdown list gives one task for each top-level item, with the lines under it;
 * an item ticked `[x]` is left out. Without a list, each paragraph is a task. Headings are only titles.
 */
export function parseTasks(text: string): { title: string; text: string }[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const item = /^ ?(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;
  const blocks: { done: boolean; lines: string[] }[] = [];
  if (lines.some((l) => item.test(l))) {
    let current: { done: boolean; lines: string[] } | undefined;
    for (const line of lines) {
      const m = item.exec(line);
      if (m) blocks.push((current = { done: (m[1] ?? " ") !== " ", lines: [m[2]!] }));
      else if (/^#{1,6}\s/.test(line)) current = undefined;
      else if (current && (line.trim() === "" || /^\s/.test(line))) current.lines.push(line.replace(/^ {1,4}/, ""));
      else if (current && line.trim()) current.lines.push(line);
    }
  } else {
    for (const part of text.replace(/\r\n/g, "\n").split(/\n\s*\n/)) {
      const kept = part.split("\n").filter((l) => !/^#{1,6}\s/.test(l));
      if (kept.join("").trim()) blocks.push({ done: false, lines: kept });
    }
  }
  return blocks.filter((b) => !b.done).map((b) => {
    const body = b.lines.join("\n").trim();
    const first = body.split("\n")[0]!.trim();
    return { title: first.length > 80 ? `${first.slice(0, 77)}...` : first, text: body };
  }).filter((t) => t.text);
}

/** "45m", "2h", "90s", or a bare number of minutes. */
export function parseDuration(text: string, flag: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*(s|m|h)?$/.exec(text.trim());
  if (!m || !(Number(m[1]) > 0)) throw new UsageError(`${flag} must be a time such as 45m, 2h or 90s.`);
  return Number(m[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[(m[2] ?? "m") as "s" | "m" | "h"];
}

/** What kind of failure an error from the provider or the network was, which decides what happens next. */
export function classify(error: string): "limit" | "auth" | "passing" {
  if (/\b(401|403)\b|unauthori[sz]ed|invalid.{0,12}(api.?key|token)|sign in again|not signed in|no key\b/i.test(error)) return "auth";
  if (/\b429\b|rate.?limit|usage limit|quota|overloaded|\b529\b|too many requests|capacity/i.test(error)) return "limit";
  return "passing";
}

/** How a refused step reads in a run's trace. The words are `keyser run --unattended`'s own. */
const NOBODY_MARK = "Nobody is here to answer";

/** One second, for the waits between tries. Tests make it shorter. */
const unit = () => Number(process.env.KEYSER_OVERNIGHT_UNIT_MS) || 1000;
/** Waits after a failure that should pass by itself, such as a dropped connection: 15 seconds, a minute, then five. */
const RETRY_WAITS = [15, 60, 300];
/** Waits after the provider said "not now": five minutes, then a quarter of an hour, then half an hour each time. */
const LIMIT_WAITS = [300, 900, 1800];

const money = (usd: number) => `$${usd.toFixed(usd < 1 ? 4 : 2)}`;
const span = (seconds: number) => (seconds < 90 ? `${Math.round(seconds)}s` : seconds < 5400 ? `${Math.round(seconds / 60)}m` : `${(seconds / 3600).toFixed(1)}h`);
const PROOF: Record<Receipt["result"], string> = { "fail-first": "PROVED, test first", proved: "CHECKED", unverified: "NOT PROVED" };

const nightsDir = (cwd: string, home = homeDir()) => join(home, "overnight", basename(sessionsDir(cwd)));
const stateFile = (dir: string) => join(dir, "state.json");

function save(dir: string, night: Night): void {
  // Written whole and then renamed, so a power cut cannot leave half a file.
  const tmp = `${stateFile(dir)}.tmp`;
  writeFileSync(tmp, JSON.stringify(night, null, 2) + "\n");
  renameSync(tmp, stateFile(dir));
}

/** The nights recorded for this folder, newest first. */
export function nights(cwd: string, home = homeDir()): { dir: string; night: Night }[] {
  const root = nightsDir(cwd, home);
  if (!existsSync(root)) return [];
  return readdirSync(root).sort().reverse().flatMap((name) => {
    try {
      const night = JSON.parse(readFileSync(stateFile(join(root, name)), "utf8")) as Night;
      // Two folders, such as my-app and my/app, can come to the same name here.
      return real(night.cwd) === real(cwd) ? [{ dir: join(root, name), night }] : [];
    } catch {
      return [];
    }
  });
}

/**
 * True when the program with this number runs and is the one that was started. Numbers are given out again after a crash
 * or a restart, and another program must not be taken for this one, let alone ended. `word` is part of its command line.
 */
function alive(pid: number | undefined, word: string): boolean {
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform === "win32") return true;
  const r = spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 5000 });
  return r.error ? true : r.stdout.includes(word);
}
const listAlive = (night: Night) => !night.ended && alive(night.pid, "overnight");
const tryAlive = (task: NightTask) => alive(task.pid, task.traceDir ?? "--trace-dir");
/** The same folder, however its name was written. */
const real = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
};

function killTree(pid: number): void {
  try {
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => {});
    else process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

const spent = (night: Night) => night.tasks.reduce((sum, t) => sum + t.costUsd, 0);

/** The report: what was asked, what happened to each task, and what shows that the finished ones work. */
export function reportMarkdown(night: Night, dir: string): string {
  const done = night.tasks.filter((t) => t.outcome === "done");
  const proved = done.filter((t) => t.result && t.result !== "unverified");
  const unpriced = night.tasks.some((t) => !t.priced);
  const out = [
    "# Overnight report",
    "",
    `- **Folder:** ${night.cwd}`,
    `- **Started:** ${night.started}${night.ended ? ` · **Ended:** ${night.ended}` : " · **Not finished**"}`,
    `- **Finished:** ${done.length} of ${night.tasks.length} tasks, ${proved.length} with proof`,
    `- **Spent:** ${unpriced ? "not known for every task: the price of the model is not known" : money(spent(night))}${night.options.budgetUsd !== undefined ? ` of a ${money(night.options.budgetUsd)} budget` : ""}`,
    ...(night.stopped ? [`- **Stopped early:** ${night.stopped}`] : []),
    "",
    "| # | Task | Outcome | Proof | Files | Cost | Time | Tries |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...night.tasks.map((t) => `| ${t.n} | ${t.title.replace(/\|/g, "\\|")} | ${t.outcome} | ${t.outcome === "done" && t.result ? PROOF[t.result] : t.outcome === "done" ? "changed nothing" : ""} | ${t.outcome === "done" ? t.changes.length : ""} | ${t.tries ? (t.priced ? money(t.costUsd) : "?") : ""} | ${t.tries ? span(t.seconds) : ""} | ${t.tries || ""} |`),
    "",
  ];
  for (const t of night.tasks) {
    out.push(`## ${t.n}. ${t.title}`, "");
    if (t.outcome === "done") {
      const receipt = t.traceDir && existsSync(join(t.traceDir, "receipt.md")) ? readFileSync(join(t.traceDir, "receipt.md"), "utf8").replace(/^### /, "") : undefined;
      out.push(receipt ? receipt.trimEnd() : "Finished without changing any files.", "");
    } else {
      out.push(`**${t.outcome}**${t.why ? `: ${t.why}` : ""}`, "");
      if (t.outcome === "running") out.push(listAlive(night) ? "It is being worked on, and what it has changed so far is in the folder." : "It was cut off. What it has changed so far is in the folder, and is put back when you run `keyser overnight` here again.", "");
      else if (t.tries) out.push("Its changes were put back, so the folder holds nothing from this task.", "");
    }
    if (t.refused) out.push(`${t.refused} step${t.refused === 1 ? " was" : "s were"} not taken, because your permission setting asks before ${t.refused === 1 ? "it" : "them"} and nobody was there to answer.`, "");
    if (t.traceDir) out.push(`Play it back: \`keyser replay ${t.traceDir}\``, "");
  }
  out.push(`_The records of this night are in ${dir}_`, "");
  return out.join("\n");
}

function summaryLines(night: Night): string[] {
  const mark: Record<Outcome, string> = { done: "✓", "not kept": "–", failed: "✗", stuck: "✗", "over budget": "✗", "out of steps": "✗", "not started": "·", pending: "·", running: "…" };
  return night.tasks.map((t) => `  ${mark[t.outcome]} ${String(t.n).padStart(2)}  ${t.outcome === "done" ? (t.result ? PROOF[t.result] : "changed nothing") : t.outcome}${t.outcome !== "done" && t.why ? `: ${t.why}` : ""}  ${t.title}`);
}

export async function overnight(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      task: { type: "string", short: "t", multiple: true },
      budget: { type: "string" },
      "task-budget": { type: "string" },
      "task-timeout": { type: "string" },
      retries: { type: "string" },
      "max-wait": { type: "string" },
      "only-proved": { type: "boolean", default: false },
      new: { type: "boolean", default: false },
      model: { type: "string" },
      check: { type: "string" },
      "fail-first": { type: "boolean", default: false },
      "max-turns": { type: "string" },
      effort: { type: "string" },
      sandbox: { type: "string" },
      approvals: { type: "string" },
      profile: { type: "string" },
      "base-url": { type: "string" },
      "allow-net": { type: "boolean", default: false },
      "no-web": { type: "boolean", default: false },
      private: { type: "boolean", default: false },
      cwd: { type: "string" },
    },
  });
  const cwd = resolve(values.cwd ?? process.cwd());
  const say = (text: string) => void process.stderr.write(text + "\n");
  const previous = nights(cwd);

  if (positionals[0] === "status" || positionals[0] === "report") {
    const last = previous[0];
    if (!last) throw new UsageError("No overnight run has been recorded for this folder.");
    process.stdout.write(reportMarkdown(last.night, last.dir));
    return last.night.tasks.every((t) => t.outcome === "done") ? 0 : 1;
  }

  if (positionals[0] === "stop") {
    // If only the list's own process died, the try it had started is still at work.
    const tryOf = ({ night }: { night: Night }) => (night.ended ? undefined : night.tasks.find((t) => t.outcome === "running" && tryAlive(t)));
    const going = previous.find((p) => listAlive(p.night) || tryOf(p));
    if (!going) throw new UsageError("No overnight run is going on in this folder.");
    const { pid } = going.night;
    const list = () => listAlive(going.night);
    if (list()) process.kill(pid!, "SIGTERM");
    for (let i = 0; i < 50 && list(); i++) await new Promise((r) => setTimeout(r, 200));
    if (list()) {
      say(`The run has not stopped yet (process ${pid}).`);
      return 1;
    }
    // Ended without being asked, as happens on Windows, the list could neither end its try nor put anything back.
    const left = tryOf(going);
    if (left) killTree(left.pid!);
    say(`Stopped. ${left ? "What the task had changed so far is still in the folder, and is put back when you run" : "Run"} \`keyser overnight\` here${left ? " again." : " to carry on with the rest."}`);
    return 0;
  }

  const dollars = (flag: "budget" | "task-budget") => {
    if (values[flag] === undefined) return undefined;
    if (!(Number(values[flag]) > 0)) throw new UsageError(`--${flag} must be an amount in US dollars above zero, such as 5.`);
    return Number(values[flag]);
  };
  const given = [...(values.task ?? []).map((text) => ({ title: text.split("\n")[0]!.slice(0, 80), text })), ...positionals.flatMap((file) => {
    if (!existsSync(file)) throw new UsageError(`${file} is not a file. Give a task file, or tasks with -t "..."`);
    return parseTasks(readFileSync(file, "utf8"));
  })];
  const working = previous.find((p) => listAlive(p.night));
  if (working) throw new UsageError(`An overnight run is already working in this folder (process ${working.night.pid}). \`keyser overnight stop\` stops it.`);
  const unfinished = values.new ? undefined : previous.find((p) => !p.night.ended);

  let dir: string;
  let night: Night;
  if (!given.length) {
    if (!unfinished) throw new UsageError('Give the tasks: keyser overnight tasks.md, or keyser overnight -t "first task" -t "second task". A task file is a Markdown list, one task for each item.');
    ({ dir, night } = unfinished);
    say(`Carrying on with the run started ${night.started}: ${night.tasks.filter((t) => t.outcome === "done").length} of ${night.tasks.length} tasks were finished.`);
  } else {
    const settings = loadSettings(cwd).values;
    const flag = (name: "model" | "check" | "max-turns" | "effort" | "sandbox" | "approvals" | "profile" | "base-url") => (values[name] === undefined ? [] : [`--${name}`, values[name]!]);
    const options: NightOptions = {
      budgetUsd: dollars("budget"),
      taskBudgetUsd: dollars("task-budget") ?? (settings.budget ? Number(settings.budget) : undefined),
      taskTimeoutMs: parseDuration(values["task-timeout"] ?? "45m", "--task-timeout"),
      retries: values.retries === undefined ? 3 : Number(values.retries),
      maxWaitMs: parseDuration(values["max-wait"] ?? "8h", "--max-wait"),
      onlyProved: values["only-proved"],
      pass: [
        ...flag("model"), ...flag("max-turns"), ...flag("effort"), ...flag("sandbox"), ...flag("approvals"), ...flag("profile"), ...flag("base-url"),
        ...(values.check !== undefined ? ["--check", values.check] : settings.check ? [] : ["--gate"]),
        ...(values["fail-first"] ? ["--fail-first"] : []), ...(values["allow-net"] ? ["--allow-net"] : []), ...(values["no-web"] ? ["--no-web"] : []), ...(values.private ? ["--private"] : []),
      ],
    };
    if (!Number.isInteger(options.retries) || options.retries < 0 || options.retries > 10) throw new UsageError("--retries must be a whole number from 0 to 10.");
    const id = new Date().toISOString().replace(/[:.]/g, "-");
    dir = join(nightsDir(cwd), id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    night = { id, cwd, started: new Date().toISOString(), options, tasks: given.map((t, i) => ({ n: i + 1, ...t, outcome: "pending", tries: 0, costUsd: 0, priced: true, seconds: 0, changes: [] })) };
  }
  const { options } = night;

  const store = SnapshotStore.open(join(dir, "snapshots"), cwd);
  if (!store || store.broken) throw new UsageError(`An overnight run needs git installed, to put a failed task's changes back.${store?.broken ? ` ${store.broken}` : ""}`);
  night.pid = process.pid;
  delete night.stopped;
  /** Puts the folder back to how it was before the task's last try. */
  const putBack = (task: NightTask) => {
    const point = store.list().find((p) => p.id === task.before);
    if (point) store.restore(point);
    delete task.before;
  };
  // A task that was being worked on when the machine went down: its half-done changes are put back, and it starts again.
  for (const task of night.tasks) {
    if (task.outcome !== "running") continue;
    // If only the list's own process died, the try it started may still be going: it is stopped before anything is put back.
    if (tryAlive(task)) {
      killTree(task.pid!);
      await new Promise((r) => setTimeout(r, 1500));
    }
    delete task.pid;
    putBack(task);
    task.outcome = "pending";
    say(`Task ${task.n} was cut off part-way. Its changes were put back and it will start again.`);
  }
  save(dir, night);

  let child: ChildProcess | undefined;
  let interrupted = false;
  const stopChild = () => {
    const running = child;
    if (!running?.pid) return;
    // Asked first, so it can stop its own commands; then made to.
    running.kill("SIGTERM");
    setTimeout(() => killTree(running.pid!), 3000).unref();
  };
  const onSignal = () => {
    interrupted = true;
    stopChild();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  // Closing the terminal is no wish to stop: the list was given to be worked through while nobody is there. What is
  // said from then on has nowhere to go, and is in the report anyway. Windows ends the program a moment later all the
  // same, so there the work is stopped properly.
  process.on("SIGHUP", process.platform === "win32" ? onSignal : () => {});
  process.stderr.on("error", () => {});
  process.stdout.on("error", () => {});
  /** Waits until a moment on the clock, so a machine that slept through it carries straight on. */
  const waitUntil = async (deadline: number) => {
    while (!interrupted && Date.now() < deadline) await new Promise((r) => setTimeout(r, Math.min(1000, Math.max(10, deadline - Date.now()))));
  };

  /** One try at one task. Resolves with how the child ended and whether it was stopped for taking too long. */
  const attempt = (task: NightTask, budget: number | undefined): Promise<{ timedOut: boolean }> => {
    const traceDir = join(dir, String(task.n), `try-${task.tries}`);
    task.traceDir = traceDir;
    mkdirSync(traceDir, { recursive: true });
    const promptFile = join(dir, String(task.n), "task.txt");
    writeFileSync(promptFile, task.text);
    const command = [...selfCommand(), "run", "--unattended", "--no-save", "--prompt-file", promptFile, "--cwd", cwd, "--trace-dir", traceDir, ...(budget !== undefined ? ["--budget", String(budget)] : []), ...options.pass];
    return new Promise((done) => {
      child = spawn(command[0]!, command.slice(1), { stdio: ["ignore", "ignore", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
      task.pid = child.pid;
      save(dir, night);
      let rest = "";
      child.stderr!.on("data", (chunk: Buffer) => {
        const parts = (rest + chunk.toString()).split("\n");
        rest = parts.pop() ?? "";
        for (const line of parts) if (line.startsWith("> ")) say(`  [${task.n}] ${line.slice(2, 100)}`);
      });
      // Time is counted only while the machine is awake: a laptop that slept for six hours has not worked for six hours.
      let active = 0;
      let last = Date.now();
      let timedOut = false;
      const tick = setInterval(() => {
        const now = Date.now();
        active += Math.min(now - last, 10_000);
        last = now;
        if (active >= options.taskTimeoutMs && !timedOut) {
          timedOut = true;
          stopChild();
        }
      }, Math.min(1000, Math.max(50, options.taskTimeoutMs / 10)));
      const finish = () => {
        clearInterval(tick);
        child = undefined;
        delete task.pid;
        done({ timedOut });
      };
      child.on("error", finish);
      child.on("close", finish);
    });
  };

  say(`${night.tasks.filter((t) => t.outcome === "pending").length} tasks to work through, one after another.${options.budgetUsd !== undefined ? ` Budget for all of them: ${money(options.budgetUsd)}.` : ""}${options.taskBudgetUsd !== undefined ? ` Each task: at most ${money(options.taskBudgetUsd)}.` : ""} Each task: at most ${span(options.taskTimeoutMs / 1000)}.`);
  say(`A step your permission setting would ask about is not taken: nobody is here to answer.`);
  if (process.platform !== "win32") say("You can close this terminal: the work goes on. `keyser overnight stop` in this folder stops it.");
  let waited = 0;
  for (const task of night.tasks) {
    if (task.outcome !== "pending") continue;
    if (interrupted || night.stopped) break;
    say(`\nTask ${task.n} of ${night.tasks.length}: ${task.title}`);
    let failures = 0;
    let limits = 0;
    for (;;) {
      const left = options.budgetUsd === undefined ? undefined : options.budgetUsd - spent(night);
      if (left !== undefined && left <= 0) {
        night.stopped = `the budget of ${money(options.budgetUsd!)} was used up`;
        break;
      }
      const budget = left === undefined ? options.taskBudgetUsd : Math.min(left, options.taskBudgetUsd ?? left);
      const before = store.take({ kind: "run", label: `before task ${task.n}` });
      if (!before) {
        night.stopped = `the folder could not be recorded${store.broken ? `: ${store.broken}` : ""}`;
        break;
      }
      task.before = before.id;
      task.outcome = "running";
      task.tries++;
      save(dir, night);
      const began = Date.now();
      const { timedOut } = await attempt(task, budget);
      const events = readTrace(task.traceDir!);
      const end = events.findLast((e) => e.type === "end");
      const status = timedOut ? "timeout" : String(end?.status ?? "error");
      const error = String(end?.error ?? (end ? "" : "the run ended without a record"));
      task.seconds += typeof end?.duration_ms === "number" ? end.duration_ms / 1000 : (Date.now() - began) / 1000;
      if (typeof end?.cost_usd === "number") task.costUsd += end.cost_usd;
      else if (events.some((e) => e.type === "model")) task.priced = false;
      if (interrupted) {
        putBack(task);
        task.outcome = "pending";
        task.tries--;
        break;
      }
      // A budget that cannot be counted cannot be kept, and spending through the night uncounted is the thing it exists to stop.
      if (!task.priced && (options.budgetUsd !== undefined || options.taskBudgetUsd !== undefined)) night.stopped = "the price of this model is not known, so the budget cannot be kept. Run it without a budget and with --max-turns, or with a model that has a price";

      task.refused = events.filter((e) => e.type === "tool" && String(e.output ?? "").includes(NOBODY_MARK)).length;
      if (status === "done") {
        const changes = store.changes(before);
        const receipt = buildReceipt(events, changes);
        if (receipt) saveReceipt(task.traceDir!, receipt);
        if (options.onlyProved && receipt?.result === "unverified") {
          putBack(task);
          task.outcome = "not kept";
          task.why = `it finished but proved nothing${receipt.why ? ` (${receipt.why})` : ""}, and --only-proved keeps only proved work`;
        } else {
          delete task.before;
          task.outcome = "done";
          task.changes = changes;
          if (receipt) task.result = receipt.result;
          else delete task.result;
          delete task.why;
        }
        break;
      }
      putBack(task);
      if (status === "timeout") {
        task.outcome = "stuck";
        task.why = `it was still going after ${span(options.taskTimeoutMs / 1000)} and was stopped`;
        break;
      }
      if (status === "max_cost") {
        task.outcome = "over budget";
        task.why = `it reached its budget${budget !== undefined ? ` of ${money(budget)}` : ""} before finishing`;
        break;
      }
      if (status === "max_turns") {
        task.outcome = "out of steps";
        task.why = "it reached the limit on model calls before finishing";
        break;
      }
      if (status !== "error") {
        task.outcome = "failed";
        task.why = `the run stopped (${status.replace(/_/g, " ")})`;
        break;
      }
      const kind = classify(error);
      const short = error.replace(/\s+/g, " ").slice(0, 200);
      if (kind === "auth") {
        task.outcome = "failed";
        task.why = `the provider refused the key or sign-in: ${short}`;
        night.stopped = "the provider refused the key or sign-in, which waiting does not fix";
        break;
      }
      if (night.stopped) {
        task.outcome = "failed";
        task.why = short;
        break;
      }
      let seconds: number;
      if (kind === "limit") {
        seconds = LIMIT_WAITS[Math.min(limits++, LIMIT_WAITS.length - 1)]!;
        if (waited + seconds * unit() > options.maxWaitMs) {
          task.outcome = "failed";
          task.why = `the provider kept refusing for lack of quota: ${short}`;
          night.stopped = `the provider's limit did not lift within ${span(options.maxWaitMs / 1000)} of waiting`;
          break;
        }
        waited += seconds * unit();
        say(`  The provider says not now (${short}). Waiting ${span(seconds)}, then starting this task again.`);
      } else {
        if (failures >= options.retries) {
          task.outcome = "failed";
          task.why = `it failed ${failures + 1} times: ${short}`;
          break;
        }
        seconds = RETRY_WAITS[Math.min(failures++, RETRY_WAITS.length - 1)]!;
        say(`  It failed (${short}). Its changes were put back. Trying again in ${span(seconds)}.`);
      }
      task.outcome = "pending";
      save(dir, night);
      await waitUntil(Date.now() + seconds * unit());
      if (interrupted) break;
    }
    save(dir, night);
    if (task.outcome !== "pending") say(summaryLines({ ...night, tasks: [task] })[0]!);
  }
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
  delete night.pid;

  if (interrupted) {
    save(dir, night);
    say(`\nStopped. The task that was running was put back. Run \`keyser overnight\` here to carry on from task ${night.tasks.find((t) => t.outcome === "pending")?.n ?? "the end"}.`);
    return 130;
  }
  for (const task of night.tasks) {
    if (task.outcome !== "pending") continue;
    task.outcome = "not started";
    task.why = night.stopped;
  }
  night.ended = new Date().toISOString();
  save(dir, night);
  const report = join(dir, "report.md");
  writeFileSync(report, reportMarkdown(night, dir));

  const done = night.tasks.filter((t) => t.outcome === "done");
  say(`\nOvernight report: ${done.length} of ${night.tasks.length} tasks finished, ${done.filter((t) => t.result && t.result !== "unverified").length} with proof.${night.tasks.every((t) => t.priced) ? ` Spent ${money(spent(night))}.` : ""}`);
  for (const line of summaryLines(night)) say(line);
  if (night.stopped) say(`\nStopped early: ${night.stopped}.`);
  const refused = night.tasks.reduce((sum, t) => sum + (t.refused ?? 0), 0);
  if (refused) say(`\n${refused} step${refused === 1 ? " was" : "s were"} not taken, because your permission setting asks before ${refused === 1 ? "it" : "them"} and nobody was there to answer. Where no sandbox holds commands, that is every command. To let a night run them: --approvals full-auto, or "always allow" the commands you trust in a session first.`);
  say(`\nThe full report, with a receipt for each task: ${report}\nShow it again with: keyser overnight status`);
  return done.length === night.tasks.length ? 0 : 1;
}
