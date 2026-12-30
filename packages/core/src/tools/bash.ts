// bash: every command has a timeout, no stdin, and bounded output. A hung command cannot hang the run.
// On Windows the same tool runs Git Bash or PowerShell; see shell.ts.
import { spawn } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";
import { wrapCommand, type Sandbox } from "../sandbox/sandbox.ts";
import { defaultShell, shellArgv, type Shell } from "../sandbox/shell.ts";
import { ToolError, type Tool } from "./types.ts";
import { spillPath } from "./output.ts";

export interface ExecResult {
  output: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  ms: number;
}

export interface ExecOptions {
  cwd: string;
  timeoutMs: number;
  /** Characters of output kept in memory: half from the start, half from the end. */
  cap: number;
  /** Without one, output over the cap is dropped instead of written to a file. */
  spillDir?: string;
  sandbox?: Sandbox;
  shell?: Shell;
  signal?: AbortSignal;
}

const KILL_GRACE_MS = 2000;
const PIPE_GRACE_MS = 300;

const WINDOWS = process.platform === "win32";

/** What every command is started with: no pager, no prompts, no colour codes. */
export const commandEnv = (): Record<string, string | undefined> => ({ ...process.env, CI: "1", TERM: "dumb", PAGER: "cat", GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0", DEBIAN_FRONTEND: "noninteractive", ...extraEnv });

let extraEnv: Record<string, string> = {};

/** Adds variables to every command from now on. A session uses it to point commands at a proxy where no sandbox can force them to. */
export function setCommandEnv(extra: Record<string, string>): void {
  extraEnv = extra;
}

/** The program and arguments that run one command line, inside the sandbox when there is one. */
export function commandArgv(command: string, sandbox?: Sandbox, shell: Shell = defaultShell()): string[] {
  return sandbox?.enabled && sandbox.backend !== "none" ? wrapCommand(sandbox, command, shell) : shellArgv(shell, command);
}

/** Runs a shell command. */
export function exec(command: string, opts: ExecOptions): Promise<ExecResult> {
  return execArgv(commandArgv(command, opts.sandbox, opts.shell), opts);
}

/** Runs a program directly, with no shell in between. */
export function execArgv(argv: string[], opts: ExecOptions): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd: opts.cwd,
      // Own process group, so a timeout kills the command and everything it started. Windows has no process
      // groups, and `detached` there would open a console window; taskkill /T walks the tree instead.
      detached: !WINDOWS,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: commandEnv(),
    });

    const half = Math.floor(opts.cap / 2);
    let head = "";
    let tail = "";
    let total = 0;
    // Synchronous writes, so the file is complete the moment the result names it.
    let spill: number | undefined;
    let spillFile: string | undefined;
    const onChunk = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      total += text.length;
      if (spill === undefined && opts.spillDir && total > opts.cap) {
        spillFile = spillPath(opts.spillDir, "bash");
        spill = openSync(spillFile, "w");
        writeSync(spill, head + tail);
      }
      if (spill !== undefined) writeSync(spill, text);
      if (head.length < half) {
        const take = text.slice(0, half - head.length);
        head += take;
        tail += text.slice(take.length);
      } else {
        tail += text;
      }
      if (tail.length > half * 2) tail = tail.slice(-half);
    };
    child.stdout.on("data", onChunk);
    child.stderr.on("data", onChunk);

    let timedOut = false;
    let settled = false;
    const killGroup = (sig: NodeJS.Signals) => {
      try {
        if (!child.pid) return;
        if (WINDOWS) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill());
        else process.kill(-child.pid, sig);
      } catch {
        // Already gone.
      }
    };
    const terminate = () => {
      killGroup("SIGTERM");
      if (!WINDOWS) setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS).unref();
    };
    const timer = setTimeout(() => { timedOut = true; terminate(); }, opts.timeoutMs);
    const onAbort = () => terminate();
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (exitCode: number | null, signal: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      child.stdout.destroy();
      child.stderr.destroy();
      if (spill !== undefined) closeSync(spill);
      if (opts.signal?.aborted) return reject(opts.signal.reason ?? new Error("aborted"));
      if (tail.length > half) tail = tail.slice(-half);
      const omitted = total - head.length - tail.length;
      const output = omitted > 0
        ? `${head}\n\n[... ${omitted} characters omitted.${spillFile ? ` Full output: ${spillFile} (use read with offset, or search)` : ""} ...]\n${tail}`
        : head + tail;
      resolve({ output, exitCode, signal, timedOut, ms: Date.now() - started });
    };

    child.on("error", (err) => {
      clearTimeout(timer);
      settled = true;
      reject(new ToolError(`Could not start the command: ${err.message}`));
    });
    // Resolve on process exit, not on pipe close: a background child that keeps the pipes open must not hold the turn.
    child.on("exit", (code, sig) => setTimeout(() => finish(code, sig), PIPE_GRACE_MS));
    child.on("close", (code, sig) => finish(code, sig));
  });
}

const NOTES = "No stdin: use non-interactive flags. Each call is a fresh shell. Commands are killed at the timeout;";

function describe(shell: Shell, jobs: boolean): string {
  const servers = jobs ? "start servers and other long-lived programs with background=true, then follow them with the job tool." : undefined;
  if (shell.kind === "powershell") {
    return `Run a PowerShell command in the working directory. This machine is Windows without bash, so write PowerShell, not bash. ${NOTES} ${servers ?? "start long-lived servers in the background with Start-Process."}`;
  }
  const windows = WINDOWS ? " This is Git Bash on Windows: write paths with forward slashes, and Windows programs are available." : "";
  return `Run a bash command in the working directory.${windows} ${NOTES} ${servers ?? "start long-lived servers in the background with \`nohup ... > log 2>&1 &\`."}`;
}

/** Starts commands that outlive the call that started them. The session supplies one; without it `bash` only runs to completion. */
export interface JobStarter {
  /** Returns what the model is told: the job's id and how to follow it. */
  start(command: string, opts: { cwd: string; sandbox?: Sandbox; shell: Shell }): string;
}

/** The command tool for one shell. Its name stays `bash` on every platform, so profiles and traces compare. */
export function shellTool(shell: Shell, jobs?: JobStarter): Tool {
  return {
  readOnly: false,
  spec: {
    name: "bash",
    description: describe(shell, Boolean(jobs)),
    schema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The command to run" },
        timeout_sec: { type: "integer", description: "Timeout in seconds. Raise it for slow builds and test suites" },
        ...(jobs ? { background: { type: "boolean" as const, description: "Start the command and return at once with a job id, for servers and watchers" } } : {}),
      },
      required: ["command"],
      additionalProperties: false,
    },
  },
  async run(input, ctx) {
    if (jobs && input.background === true) return jobs.start(String(input.command), { cwd: ctx.cwd, sandbox: ctx.sandbox, shell });
    const { bashTimeoutSec, bashMaxTimeoutSec, toolOutputCap } = ctx.profile;
    const timeoutSec = Math.min(bashMaxTimeoutSec, Math.max(1, Number(input.timeout_sec ?? bashTimeoutSec)));
    const r = await exec(String(input.command), { cwd: ctx.cwd, timeoutMs: timeoutSec * 1000, cap: toolOutputCap - 300, spillDir: ctx.spillDir, sandbox: ctx.sandbox, shell, signal: ctx.signal });
    // Windows programs end lines with \r\n; the model reads and writes \n.
    const body = (WINDOWS ? r.output.replaceAll("\r\n", "\n") : r.output).trimEnd();
    if (r.timedOut) {
      throw new ToolError(
        `${body}\n\n[Timed out after ${timeoutSec}s and was killed. If it needs longer, pass a larger timeout_sec (max ${bashMaxTimeoutSec}). If it waits for input or never exits, run it differently.]`.trimStart(),
      );
    }
    if (r.exitCode === 0) return body;
    const status = r.exitCode === null ? `killed by ${r.signal}` : `exit code ${r.exitCode}`;
    throw new ToolError(`${body}\n\n[${status}]`.trimStart());
  },
  };
}

export const bashTool: Tool = shellTool(defaultShell());
