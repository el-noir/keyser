// Background jobs: commands that keep running after the call that started them, such as a dev server. Each job
// writes to its own log file, and the `job` tool reads what is new, waits for more, or stops it.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { commandArgv, commandEnv, type JobStarter } from "@agent-harness/core/tools/bash.ts";
import { ToolError, type Tool } from "@agent-harness/core/tools/types.ts";
import { Guard } from "./guard.ts";

const WINDOWS = process.platform === "win32";
const MAX_JOBS = 8;
const MAX_WAIT_SEC = 120;
/** A program that asks again and again into nothing prints gigabytes a second. It is stopped before the disk is full. */
const MAX_LOG = 1_000_000_000;
const LOOK_MS = 250;

interface Job {
  id: string;
  command: string;
  child: ChildProcess;
  log: string;
  /** How much of the log the model has already been shown. */
  shown: number;
  startedAt: number;
  exit?: { code: number | null; signal: string | null };
  stopped?: boolean;
  /** Stopped from here because it would not stop printing. */
  flooded?: boolean;
  /** Its first program ended and left others running, as `server &` does. */
  left?: boolean;
}

/** True when a program of the group that `pid` led is still running. */
function groupLives(pid: number | undefined): boolean {
  if (!pid || WINDOWS) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class JobManager implements JobStarter {
  private jobs = new Map<string, Job>();
  private n = 0;
  private watch: ReturnType<typeof setInterval> | undefined;

  /** `dir` is where the log files go. `cap` is the most characters of output one read returns, `maxLog` the most bytes one job may print. */
  constructor(private dir: string, private cap = 12_000, private guard = new Guard(), private maxLog = MAX_LOG) {}

  /** Looks at how much the jobs have printed, for as long as any is running. */
  private look(): void {
    const going = [...this.jobs.values()].filter((j) => !j.exit || this.leftovers(j));
    for (const job of going) {
      if (job.flooded || this.size(job) <= this.maxLog) continue;
      job.flooded = true;
      this.kill(job);
    }
    if (going.length) return;
    clearInterval(this.watch);
    this.watch = undefined;
  }

  start(command: string, opts: Parameters<JobStarter["start"]>[1]): string {
    const running = [...this.jobs.values()].filter((j) => !j.exit);
    if (running.length >= MAX_JOBS) throw new ToolError(`${MAX_JOBS} background jobs are already running: ${running.map((j) => j.id).join(", ")}. Stop one with the job tool first.`);
    mkdirSync(this.dir, { recursive: true });
    const id = `job${++this.n}`;
    const log = join(this.dir, `${id}.log`);
    const out = openSync(log, "w");
    const argv = commandArgv(command, opts.sandbox, opts.shell);
    let child: ChildProcess;
    try {
      // Own process group, so stopping the job stops everything it started. Windows walks the tree with taskkill instead.
      child = spawn(argv[0]!, argv.slice(1), { cwd: opts.cwd, detached: !WINDOWS, windowsHide: true, stdio: ["ignore", out, out], env: commandEnv() });
    } finally {
      closeSync(out);
    }
    const job: Job = { id, command, child, log, shown: 0, startedAt: Date.now() };
    if (child.pid) this.guard.add(child.pid);
    child.on("exit", (code, signal) => {
      job.exit = { code, signal };
      // Programs it left behind are still this job's. They end with it or with the session, and not later.
      job.left = groupLives(child.pid);
      if (child.pid && !job.left) this.guard.drop(child.pid);
    });
    child.on("error", (err) => { job.exit ??= { code: -1, signal: err.message }; });
    this.jobs.set(id, job);
    this.watch ??= setInterval(() => this.look(), LOOK_MS);
    this.watch.unref();
    return `Started in the background as ${id}. It keeps running after this call. Read its output with job (id="${id}", action="output"; add wait_sec to wait for it to print or finish), and stop it with action="stop".`;
  }

  private get(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw new ToolError(this.jobs.size ? `There is no job "${id}". Jobs: ${[...this.jobs.keys()].join(", ")}.` : `There is no job "${id}". No background job has been started; start one with bash and background=true.`);
    return job;
  }

  private status(job: Job): string {
    if (!job.exit) return `running for ${Math.round((Date.now() - job.startedAt) / 1000)}s`;
    if (job.stopped) return "stopped";
    if (job.flooded) return `stopped, because it printed more than ${Math.round(this.maxLog / 1e6)} MB. If it should run on, start it again with its output cut down or sent to /dev/null`;
    return (job.exit.code === null ? `killed by ${job.exit.signal}` : `exited with code ${job.exit.code}`) + (this.leftovers(job) ? ", and left programs running that stop with the job" : "");
  }

  /** Asked anew each time: once the group is empty its number can go to another program, which is not ours to touch. */
  private leftovers(job: Job): boolean {
    if (job.left && !groupLives(job.child.pid)) {
      job.left = false;
      this.guard.drop(job.child.pid!);
    }
    return Boolean(job.left);
  }

  private size(job: Job): number {
    try {
      return statSync(job.log).size;
    } catch {
      return 0;
    }
  }

  /** What the job printed since the last read. Waits up to `waitSec` for new output or for the job to end. */
  async output(id: string, waitSec = 0, signal?: AbortSignal): Promise<string> {
    const job = this.get(id);
    const deadline = Date.now() + Math.min(MAX_WAIT_SEC, Math.max(0, waitSec)) * 1000;
    while (!job.exit && this.size(job) <= job.shown && Date.now() < deadline && !signal?.aborted) await new Promise((r) => setTimeout(r, 150));
    // The exit event can arrive a moment before the last bytes reach the file.
    if (job.exit) await new Promise((r) => setTimeout(r, 50));
    const size = this.size(job);
    let text = "";
    let skipped = 0;
    if (size > job.shown) {
      // Only the newest part of a flood is worth the model's attention; the file has the rest.
      const from = Math.max(job.shown, size - this.cap);
      skipped = from - job.shown;
      const buf = Buffer.alloc(size - from);
      const fd = openSync(job.log, "r");
      try {
        readSync(fd, buf, 0, buf.length, from);
      } finally {
        closeSync(fd);
      }
      text = buf.toString("utf8").replaceAll("\r\n", "\n");
      job.shown = size;
    }
    const head = `[${job.id}: ${this.status(job)}]`;
    const note = skipped ? `[... ${skipped} earlier bytes skipped. Full log: ${job.log} ...]\n` : "";
    return `${head}\n${note}${text.trimEnd() || (job.exit ? "(no more output)" : "(no new output yet)")}`;
  }

  async stop(id: string): Promise<string> {
    const job = this.get(id);
    if (job.exit && !this.leftovers(job)) return `${job.id} had already ended (${this.status(job)}).`;
    job.stopped = true;
    this.kill(job);
    for (let i = 0; i < 40 && (!job.exit || this.leftovers(job)); i++) await new Promise((r) => setTimeout(r, 100));
    return job.exit && !job.left ? `Stopped ${job.id}.` : `Asked ${job.id} to stop, but it has not ended yet.`;
  }

  list(): string {
    if (!this.jobs.size) return "No background jobs.";
    return [...this.jobs.values()].map((j) => `${j.id}  ${this.status(j)}  ${j.command.replace(/\s+/g, " ").slice(0, 100)}`).join("\n");
  }

  private kill(job: Job): void {
    const pid = job.child.pid;
    if (!pid) return;
    try {
      if (WINDOWS) spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      else process.kill(-pid, "SIGTERM");
    } catch {
      // Already gone.
    }
    if (!WINDOWS) {
      setTimeout(() => {
        try {
          if (!job.exit || this.leftovers(job)) process.kill(-pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }, 2000).unref();
    }
  }

  /** Stops every job at once, for when the session ends. Nothing started here may outlive it. */
  stopAll(): void {
    for (const job of this.jobs.values()) {
      if (job.exit && !this.leftovers(job)) continue;
      job.stopped = true;
      const pid = job.child.pid;
      if (!pid) continue;
      try {
        if (WINDOWS) spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        else process.kill(-pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }

  get running(): number {
    return [...this.jobs.values()].filter((j) => !j.exit).length;
  }
}

export function jobTool(jobs: JobManager): Tool {
  return {
    // Reading a job's output changes nothing, but stopping one does, so calls run one at a time.
    readOnly: false,
    asks: false,
    spec: {
      name: "job",
      description: 'Follow or stop a background job started by bash with background=true. action "output" returns what it printed since your last look and whether it is still running; "stop" ends it; "list" shows every job.',
      schema: {
        type: "object",
        properties: {
          action: { type: "string", description: '"output", "stop" or "list"' },
          id: { type: "string", description: "The job id, such as job1. Not needed for list" },
          wait_sec: { type: "integer", description: `With output: wait up to this many seconds for new output or for the job to end. Max ${MAX_WAIT_SEC}` },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    async run(input, ctx) {
      const action = String(input.action);
      if (action === "list") return jobs.list();
      if (action !== "output" && action !== "stop") throw new ToolError('action must be "output", "stop" or "list".');
      if (!input.id) throw new ToolError(`Give the job id. ${jobs.list()}`);
      return action === "stop" ? jobs.stop(String(input.id)) : jobs.output(String(input.id), Number(input.wait_sec ?? 0), ctx.signal);
    },
  };
}
