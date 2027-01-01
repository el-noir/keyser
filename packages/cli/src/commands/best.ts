// `keyser best`: the same task tried several times side by side, each in its own copy of the folder. The attempts
// are ranked by what was recorded about them, never by what they say, and the best one is brought into the folder.
import { spawn } from "node:child_process";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import { selfCommand } from "@agent-harness/security/bridge.ts";
import { loadScope } from "@agent-harness/security/scope.ts";
import { SnapshotStore, type Change } from "@agent-harness/tools/snapshots.ts";
import { loadSettings } from "../config/settings.ts";
import { buildReceipt, readTrace, receiptText, type Receipt } from "../proof/receipt.ts";
import { sessionsDir } from "../session/store.ts";
import { UsageError } from "../io/usage.ts";
import { engagementFiles } from "./scope.ts";

/** Folders that are large, rebuilt by a tool, and only read by the work: each attempt shares the original's. */
const SHARED = new Set(["node_modules", ".venv", "venv"]);
/** Never copied: an attempt is not a repository, so it cannot touch the project's history. */
const LEFT_OUT = new Set([".git"]);
const MAX_ATTEMPTS = 6;

export interface Attempt {
  n: number;
  model: string | undefined;
  dir: string;
  traceDir: string;
  receipt: Receipt | undefined;
  changes: Change[];
  /** How the run ended: the trace's own word, or why it could not be read. */
  status: string;
}

/** Copies a folder for one attempt. Shared folders become links to the original, which the sandbox lets it read and not write. */
export function copyFolder(from: string, to: string): void {
  const links: [string, string][] = [];
  cpSync(from, to, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (src) => {
      const name = basename(src);
      if (src === from) return true;
      if (LEFT_OUT.has(name)) return false;
      if (SHARED.has(name) && lstatSync(src).isDirectory()) {
        links.push([src, join(to, relative(from, src))]);
        return false;
      }
      const kind = lstatSync(src);
      return kind.isFile() || kind.isDirectory() || kind.isSymbolicLink();
    },
  });
  for (const [target, link] of links) {
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
  }
}

const lines = (a: Attempt) => a.changes.reduce((n, c) => n + c.added + c.removed, 0);

/** Higher is better. Proof comes first; among equals, the smaller change, then the cheaper run. */
export function rank(a: Attempt): number[] {
  const r = a.receipt;
  const proof = !r || !a.changes.length ? -1 : r.result === "fail-first" ? 3 : r.result === "proved" ? (r.check?.after === "passed" ? 2 : 1) : 0;
  return [proof, -lines(a), -(r?.costUsd ?? 0)];
}

export function pickBest(attempts: Attempt[]): Attempt | undefined {
  const sorted = [...attempts].sort((x, y) => {
    const [a, b] = [rank(x), rank(y)];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i]! - a[i]!;
    return x.n - y.n;
  });
  // Work that proved nothing is not brought in by itself, however small it is.
  return sorted[0] && rank(sorted[0])[0]! >= 1 ? sorted[0] : undefined;
}

const RESULT: Record<Receipt["result"], string> = { "fail-first": "proved, test first", proved: "checked", unverified: "not proved" };

export function attemptLine(a: Attempt, best: Attempt | undefined): string {
  const r = a.receipt;
  const what = !a.changes.length ? `changed nothing (${a.status.replace("_", " ")})` : `${r ? RESULT[r.result] : "not proved"}${r?.why ? `: ${r.why}` : ""}`;
  const size = a.changes.length ? ` · ${a.changes.length} file${a.changes.length === 1 ? "" : "s"}, ${lines(a)} line${lines(a) === 1 ? "" : "s"}` : "";
  const cost = r?.costUsd != null ? ` · $${r.costUsd.toFixed(4)}` : "";
  return `${a === best ? "→" : " "} ${a.n}  ${what}${size}${cost}${a.model ? `  (${a.model})` : ""}`;
}

/** Brings one attempt's changes into the real folder. */
export function applyChanges(from: string, to: string, changes: Change[]): void {
  for (const c of changes) {
    const target = join(to, c.path);
    if (c.status === "removed") rmSync(target, { force: true });
    else {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(from, c.path), target);
    }
  }
}

export async function best(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      attempts: { type: "string", short: "n" },
      models: { type: "string" },
      model: { type: "string" },
      "prompt-file": { type: "string" },
      prompt: { type: "string", short: "p" },
      check: { type: "string" },
      "fail-first": { type: "boolean", default: false },
      budget: { type: "string" },
      "max-turns": { type: "string" },
      effort: { type: "string" },
      sandbox: { type: "string" },
      "allow-net": { type: "boolean", default: false },
      "no-apply": { type: "boolean", default: false },
      keep: { type: "boolean", default: false },
      cwd: { type: "string" },
    },
  });
  const cwd = resolve(values.cwd ?? process.cwd());
  const task = values["prompt-file"] ? readFileSync(values["prompt-file"], "utf8") : (values.prompt ?? positionals.join(" "));
  if (!task.trim()) throw new UsageError('Say what to do: keyser best "make the slow search fast", with -n for how many attempts.');
  const count = values.attempts === undefined ? 3 : Number(values.attempts);
  if (!Number.isInteger(count) || count < 2 || count > MAX_ATTEMPTS) throw new UsageError(`-n must be a whole number from 2 to ${MAX_ATTEMPTS}.`);
  // Attempts run in copies of the folder, and a security engagement belongs to the folder itself: its lock would not follow them.
  if (loadScope(engagementFiles(cwd).scope)?.active) throw new UsageError("This folder has a security engagement, and attempts in copies of it would run outside its lock. Use an ordinary session here, or switch the engagement off first.");
  const models = (values.models ?? values.model ?? "").split(",").map((m) => m.trim()).filter(Boolean);
  const say = (text: string) => process.stderr.write(text + "\n");

  const root = join(homeDir(), "attempts", basename(sessionsDir(cwd)), new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(root, { recursive: true, mode: 0o700 });
  // What the real folder looked like at the start, to see at the end whether someone changed it meanwhile.
  const mine = SnapshotStore.open(join(root, "original"), cwd);
  if (!mine || mine.broken) throw new UsageError(`Attempts need git installed, to compare what each one changed.${mine?.broken ? ` ${mine.broken}` : ""}`);
  const startOfMine = mine.take({ kind: "run", label: "start" });
  const promptFile = join(root, "task.txt");
  writeFileSync(promptFile, task);

  const check = values.check ?? loadSettings(cwd).values.check;
  say(`Trying ${count} ways${models.length > 1 ? ` with ${models.join(", ")}` : ""}, each in its own copy of this folder.${check ? ` Each must pass: ${check}` : ""}`);
  const attempts = await Promise.all(
    Array.from({ length: count }, async (_, i): Promise<Attempt> => {
      const n = i + 1;
      const model = models.length ? models[i % models.length] : undefined;
      const dir = join(root, String(n), "work");
      const traceDir = join(root, String(n), "trace");
      mkdirSync(dirname(dir), { recursive: true });
      copyFolder(cwd, dir);
      const store = SnapshotStore.open(join(root, String(n), "snapshots"), dir)!;
      const start = store.take({ kind: "run", label: "start" });
      const pass = (flag: "budget" | "max-turns" | "effort" | "sandbox") => (values[flag] === undefined ? [] : [`--${flag}`, values[flag]!]);
      const command = [
        ...selfCommand(), "run", "--prompt-file", promptFile, "--cwd", dir, "--trace-dir", traceDir, "--no-scope", "--no-save",
        ...(model ? ["--model", model] : []), ...(check ? ["--check", check] : ["--gate"]), ...(values["fail-first"] ? ["--fail-first"] : []),
        ...pass("budget"), ...pass("max-turns"), ...pass("effort"), ...pass("sandbox"), ...(values["allow-net"] ? ["--allow-net"] : []),
      ];
      const code = await new Promise<number | null>((done) => {
        const child = spawn(command[0]!, command.slice(1), { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
        let rest = "";
        // Each tool call the attempt makes is shown as one short line, so the wait is not silent.
        child.stderr.on("data", (chunk: Buffer) => {
          const parts = (rest + chunk.toString()).split("\n");
          rest = parts.pop() ?? "";
          for (const line of parts) if (line.startsWith("> ")) say(`  [${n}] ${line.slice(2, 100)}`);
        });
        child.on("error", () => done(null));
        child.on("close", done);
      });
      let changes: Change[] = [];
      let receipt: Receipt | undefined;
      let status = code === null ? "could not start" : "error";
      try {
        changes = start ? store.changes(start) : [];
        const events = readTrace(traceDir);
        status = String(events.findLast((e) => e.type === "end")?.status ?? status);
        receipt = buildReceipt(events, changes);
      } catch {
        // An attempt whose records cannot be read counts as one that proved nothing.
      }
      const attempt = { n, model, dir, traceDir, receipt, changes, status };
      say(`  [${n}] finished: ${attemptLine(attempt, undefined).slice(5)}`);
      return attempt;
    }),
  );

  const winner = pickBest(attempts);
  say("");
  for (const a of attempts) say(attemptLine(a, winner));
  const total = attempts.reduce((sum, a) => sum + (a.receipt?.costUsd ?? 0), 0);
  if (total) say(`  All attempts together: $${total.toFixed(4)}`);
  say("");
  const tidy = () => {
    if (!values.keep) rmSync(root, { recursive: true, force: true });
  };
  if (!winner) {
    say(`No attempt proved its work, so nothing was brought into this folder. The attempts are kept in ${root}`);
    return 1;
  }
  say(receiptText(winner.receipt!));
  if (values["no-apply"]) {
    say(`\nAttempt ${winner.n} is the best. Nothing was changed here (--no-apply). Its folder: ${winner.dir}`);
    return 0;
  }
  const touched = new Set((startOfMine ? mine.changes(startOfMine) : []).map((c) => c.path));
  const clash = winner.changes.filter((c) => touched.has(c.path)).map((c) => c.path);
  if (clash.length) {
    say(`\nAttempt ${winner.n} is the best, but these files changed here while the attempts ran, so it was not brought in: ${clash.join(", ")}. Its folder: ${winner.dir}`);
    return 1;
  }
  applyChanges(winner.dir, cwd, winner.changes);
  say(`\nBrought attempt ${winner.n} into this folder: ${winner.changes.length} file${winner.changes.length === 1 ? "" : "s"}.${values.keep ? ` The attempts are kept in ${root}` : ""}`);
  tidy();
  return 0;
}
