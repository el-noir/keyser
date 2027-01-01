// Runs worker agents: each is a `keyser run` of its own in a copy of the project, and what it changed is brought
// back file by file. Nothing a worker did reaches the project unless it finished, and a file that changed in both
// places in the same lines is never overwritten.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { selfCommand } from "@agent-harness/security/bridge.ts";
import { SnapshotStore, type Change, type Snapshot } from "@agent-harness/tools/snapshots.ts";
import type { WorkerJob, WorkerReport, WorkerRunner } from "@agent-harness/tools/workers.ts";
import { copyFolder } from "../commands/best.ts";
import { readTrace } from "../proof/receipt.ts";

export interface WorkerSetup {
  /** The real project. */
  cwd: string;
  /** Where the copies and their records go. */
  dir: string;
  /** Flags for every worker's `keyser run`: the model and the rest of what the session was started with. Read at each call, since the model can change. */
  flags: () => string[];
  /** Adds what a worker spent to the session's own count. */
  charge?: (usage: { input: number; output: number; cacheRead: number; cacheWrite: number }) => void;
  /** Told as workers start, act and finish, one short line each. */
  onProgress?: (line: string) => void;
}

/** Set in a worker's environment, so a worker is not offered workers of its own. */
export const WORKER_ENV = "KEYSER_WORKER";

const same = (a: Buffer | undefined, b: Buffer | undefined) => (a === undefined || b === undefined ? a === b : a.equals(b));
const read = (path: string) => (existsSync(path) ? readFileSync(path) : undefined);
const isText = (b: Buffer) => !b.subarray(0, 8000).includes(0);

/** True when `path` under `root`, or any folder on the way to it, is a link. Reading or writing it would act somewhere else. */
function throughLink(root: string, path: string): boolean {
  let at = root;
  for (const part of path.split(/[\\/]/)) {
    at += sep + part;
    if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) return true;
  }
  return false;
}

/**
 * Brings one worker's changes into the project. `base` is each file as the worker first saw it. A file the project
 * still has that way is simply replaced. One that changed here too is combined line by line when that is clean.
 */
export function bringBack(opts: { cwd: string; copy: string; changes: Change[]; base: (path: string) => Buffer | undefined; keep: string }): Pick<WorkerReport, "applied" | "merged" | "clashes" | "links"> {
  const out: Pick<WorkerReport, "applied" | "merged" | "clashes"> & { links: string[] } = { applied: [], merged: [], clashes: [], links: [] };
  for (const change of opts.changes) {
    // This runs outside the sandbox. A link, in the project or made by the worker, could point anywhere on the machine.
    if (throughLink(opts.cwd, change.path) || throughLink(opts.copy, change.path)) {
      out.links.push(change.path);
      continue;
    }
    const target = join(opts.cwd, change.path);
    const [base, mine, theirs] = [opts.base(change.path), read(target), change.status === "removed" ? undefined : read(join(opts.copy, change.path))];
    const put = (content: Buffer | undefined) => {
      if (content === undefined) rmSync(target, { force: true });
      else {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content);
      }
    };
    if (same(mine, theirs)) continue;
    if (same(mine, base)) {
      put(theirs);
      out.applied.push(change.path);
      continue;
    }
    // Changed in both places. Three versions of a text file can be combined when the changes are in different lines.
    if (base && mine && theirs && isText(base) && isText(mine) && isText(theirs)) {
      const tmp = join(opts.keep, ".merge");
      mkdirSync(tmp, { recursive: true });
      const names = ["mine", "base", "theirs"].map((n) => join(tmp, n));
      [mine, base, theirs].forEach((content, i) => writeFileSync(names[i]!, content));
      const merged = spawnSync("git", ["merge-file", "-p", "--", ...names], { timeout: 30_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
      rmSync(tmp, { recursive: true, force: true });
      if (merged.status === 0) {
        put(merged.stdout);
        out.merged.push(change.path);
        continue;
      }
    }
    const kept = join(opts.keep, change.path);
    mkdirSync(dirname(kept), { recursive: true });
    writeFileSync(kept, theirs ?? "");
    out.clashes.push({ path: change.path, kept: theirs === undefined ? `${kept} (empty: the worker removed the file)` : kept });
  }
  return out;
}

export function workerRunner(setup: WorkerSetup): WorkerRunner {
  let batches = 0;
  // One worker's changes are brought back at a time, so two that finish together cannot write the same file at once.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => T): Promise<T> => {
    const next = queue.then(work);
    queue = next.catch(() => {});
    return next;
  };

  const one = async (job: WorkerJob, root: string, n: number, signal?: AbortSignal): Promise<WorkerReport> => {
    const report: WorkerReport = { description: job.description, status: "error", text: "", applied: [], merged: [], clashes: [], refused: 0 };
    const copy = join(root, "work");
    const traceDir = join(root, "trace");
    let store: SnapshotStore | undefined;
    let start: Snapshot | undefined;
    try {
      mkdirSync(root, { recursive: true });
      copyFolder(setup.cwd, copy);
      store = SnapshotStore.open(join(root, "snapshots"), copy);
      start = store?.take({ kind: "run", label: "start" });
    } catch (e) {
      return { ...report, error: `its copy of the project could not be made: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (!store || !start) return { ...report, error: "git is needed to see what a worker changed, and it is not installed" };
    const promptFile = join(root, "task.txt");
    writeFileSync(promptFile, job.prompt);
    const command = [...selfCommand(), "run", "--unattended", "--no-scope", "--no-save", "--prompt-file", promptFile, "--cwd", copy, "--trace-dir", traceDir, ...setup.flags()];
    setup.onProgress?.(`worker ${n} started: ${job.description}`);
    report.text = await new Promise<string>((done) => {
      const child = spawn(command[0]!, command.slice(1), { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, [WORKER_ENV]: "1" } });
      let out = "";
      let rest = "";
      child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => {
        const parts = (rest + chunk.toString()).split("\n");
        rest = parts.pop() ?? "";
        for (const line of parts) if (line.startsWith("> ")) setup.onProgress?.(`worker ${n}: ${line.slice(2, 90)}`);
      });
      // Asked to stop, so it can stop its own commands. It answers to the same interrupt as the session.
      const stop = () => child.kill("SIGTERM");
      signal?.addEventListener("abort", stop, { once: true });
      const finish = () => {
        signal?.removeEventListener("abort", stop);
        done(out);
      };
      child.on("error", finish);
      child.on("close", finish);
    });
    const events = readTrace(traceDir);
    const end = events.findLast((e) => e.type === "end");
    report.status = signal?.aborted ? "aborted" : String(end?.status ?? "error");
    if (typeof end?.error === "string") report.error = end.error;
    else if (!end) report.error = "it ended without a record";
    report.refused = events.filter((e) => e.type === "tool" && String(e.output ?? "").includes("Nobody is here to answer")).length;
    try {
      const s = JSON.parse(readFileSync(join(traceDir, "summary.json"), "utf8")) as Record<string, number>;
      setup.charge?.({ input: (s.input_tokens ?? 0) - (s.cache_read_tokens ?? 0) - (s.cache_write_tokens ?? 0), output: s.output_tokens ?? 0, cacheRead: s.cache_read_tokens ?? 0, cacheWrite: s.cache_write_tokens ?? 0 });
    } catch {
      // No summary: the worker never reached the model, so it spent nothing.
    }
    if (report.status !== "done") {
      setup.onProgress?.(`worker ${n} stopped early: ${report.error ?? report.status}`);
      return { ...report, copy };
    }
    const base = start;
    const back = await inTurn(() => bringBack({ cwd: setup.cwd, copy, changes: store.changes(base), base: (path) => store.fileAt(base, path), keep: join(root, "clash") }));
    Object.assign(report, back);
    // The copy has done its job. The trace, and the worker's side of any clash, stay.
    rmSync(copy, { recursive: true, force: true });
    rmSync(join(root, "snapshots"), { recursive: true, force: true });
    setup.onProgress?.(`worker ${n} finished: ${back.applied.length + back.merged.length} file${back.applied.length + back.merged.length === 1 ? "" : "s"} brought in${back.clashes.length ? `, ${back.clashes.length} clash${back.clashes.length === 1 ? "" : "es"}` : ""}`);
    return report;
  };

  return async (jobs, signal) => {
    const batch = join(setup.dir, String(++batches));
    return Promise.all(jobs.map((job, i) => one(job, join(batch, String(i + 1)), i + 1, signal)));
  };
}
