// The completion gate. When the model says it is done, the gate looks at what the run actually did before the
// harness accepts that. If the work is unverified it sends the model back with the reason, a bounded number of
// times. It costs nothing on runs that change nothing, and it only ever appends to the conversation.
import type { Sandbox } from "../sandbox/sandbox.ts";
import { exec } from "../tools/bash.ts";
import type { ToolCall, ToolResult } from "../types.ts";

export interface GateOptions {
  /** A command that must pass before the agent may finish, such as the project's test command. */
  check?: string;
  /** Default 300. */
  checkTimeoutSec?: number;
  /** Most times one run is sent back. Default 3. After that the run ends and is reported as unverified. */
  maxPushbacks?: number;
  /** The built-in rule: changed files need something run after them. On unless a check command is given or this is false. */
  rule?: boolean;
  /**
   * Fail first: the work only counts once a command was seen failing, then passing after a change. It proves the
   * test catches the problem and the change fixes it. The session can switch this per run.
   */
  failFirst?: boolean;
}

/** One run of the check command, kept for the trace and the receipt. */
export interface CheckRun {
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  ms: number;
  /** The end of what it printed. */
  tail: string;
}

export interface GateContext {
  cwd: string;
  spillDir: string;
  sandbox?: Sandbox;
  signal?: AbortSignal;
}

export interface GateVerdict {
  /** True when the agent may finish. */
  pass: boolean;
  /** Why not, in a few words, for the trace and the screen. */
  reason?: "unverified_changes" | "failed_command" | "check_failed" | "no_failing_test";
  /** The check command's run behind this verdict, when one ran. */
  ran?: CheckRun;
  /** What the model is told when it is sent back. */
  message?: string;
}

/** Commands that look at things without proving anything works. Running one after an edit is not verification. */
const LOOKING = /^(ls|dir|cat|type|head|tail|wc|pwd|cd|echo|printf|true|which|where|stat|tree|file|grep|rg|find|sort|uniq|cut|sed -n|git (status|diff|log|show|branch|blame)|get-childitem|get-content|select-string)(\s|$)/i;

export function onlyLooks(command: string): boolean {
  return command.split(/&&|\|\||[;|\n]/).map((part) => part.trim()).filter(Boolean).every((part) => LOOKING.test(part));
}

/** Files that are read by people and not run: notes and documentation. */
const PROSE = /\.(md|mdx|markdown|rst|adoc)$|(^|[\\/])(LICENSE|NOTICE|AUTHORS|CHANGELOG)$/i;
const CHECK_OUTPUT_CAP = 6000;

/** Added to a task that is to be proved test-first, so the model works in that order from the start. */
export const FAIL_FIRST_NOTE = "Prove this test-first. (1) Write a test that reproduces the problem or shows the missing behaviour. (2) Run it and see it fail. (3) Make the change. (4) Run the very same command again and see it pass. Do not weaken a test to make it pass. The harness watches the commands and only accepts the work once one has failed before your change and passed after it.";

export class CompletionGate {
  /** Files changed since the last command that could have verified them. */
  private unverified = new Set<string>();
  private failed: string | undefined;
  /** True when something changed since the check command last passed. */
  private dirty = false;
  private pushbacks = 0;
  /** Commands that failed in this run, and whether a file changed since. */
  private reds = new Map<string, boolean>();
  /** The command that went from failing to passing across a change, once one has. */
  private redGreen: string | undefined;
  private changedThisRun = false;
  private baselineFailed = false;
  failFirst: boolean;
  private rule: boolean;

  constructor(private opts: GateOptions = {}) {
    this.failFirst = opts.failFirst ?? false;
    this.rule = opts.rule ?? !opts.check;
  }

  /** False when nothing is asked of the run, so the agent need not announce a check. */
  get active(): boolean {
    return Boolean(this.opts.check) || this.rule || this.failFirst;
  }

  /** Called at the start of each run. What earlier runs left unverified still counts. */
  startRun(): void {
    this.pushbacks = 0;
    this.reds.clear();
    this.redGreen = undefined;
    this.changedThisRun = false;
    this.baselineFailed = false;
  }

  /**
   * With fail-first and a check command, the check runs once before any work. If it already fails, that is the
   * "before" of the proof. Returns the run, for the trace.
   */
  async baseline(ctx: GateContext): Promise<CheckRun | undefined> {
    if (!this.failFirst || !this.opts.check) return undefined;
    const ran = await this.execCheck(this.opts.check, ctx);
    this.baselineFailed = ran.exitCode !== 0 || ran.timedOut;
    return ran;
  }

  /** The command that proved the change by failing before it and passing after, if any. */
  get proof(): string | undefined {
    return this.redGreen;
  }

  /** Called with every tool call and its result, in order. */
  observe(call: ToolCall, result: ToolResult): void {
    if (call.name === "write" || call.name === "edit") {
      if (result.isError) return;
      // Nothing can be run to show that prose is right, so sending the model back over it only costs a round.
      if (!PROSE.test(String(call.input.path))) this.unverified.add(String(call.input.path));
      this.dirty = true;
      this.changedThisRun = true;
      for (const command of this.reds.keys()) this.reds.set(command, true);
    } else if (call.name === "bash") {
      const command = String(call.input.command ?? "");
      // Starting something in the background proves nothing yet, whichever way it goes later.
      if (onlyLooks(command) || call.input.background === true || result.output.startsWith("The user declined")) return;
      this.dirty = true;
      if (result.isError) {
        this.failed = command;
        if (!this.reds.has(command)) this.reds.set(command, false);
      } else {
        if (this.reds.get(command)) this.redGreen ??= command;
        this.unverified.clear();
        this.failed = undefined;
      }
    }
  }

  /** Called when the model stops without a tool call. */
  async review(ctx: GateContext): Promise<GateVerdict> {
    if (!this.active || this.pushbacks >= (this.opts.maxPushbacks ?? 3)) return { pass: true };
    let verdict: GateVerdict = this.opts.check ? await this.runCheck(this.opts.check, ctx) : this.rule ? this.inspect() : { pass: true };
    if (verdict.pass && this.missingProof()) {
      verdict = {
        ...verdict,
        pass: false,
        reason: "no_failing_test",
        message: `Before you finish: this task is to be proved test-first, and no command has yet failed before your change and passed after it.\n\n1. Write a test that reproduces the problem (or shows the missing behaviour).\n2. Run it and see it fail. If it passes, it does not test the problem.\n3. Make the change.\n4. Run the very same command again and see it pass.\n\nIf your change is already in place, undo it for step 2 or write the test so that the old behaviour fails it. Do not weaken a test to get there. If no test can be written for this, say plainly why in your final reply.`,
      };
    }
    if (!verdict.pass) this.pushbacks++;
    return verdict;
  }

  private missingProof(): boolean {
    if (!this.failFirst || !this.changedThisRun || this.redGreen) return false;
    // A check that failed before the work and passes now is the same proof.
    if (this.opts.check && this.baselineFailed && !this.dirty) {
      this.redGreen = this.opts.check;
      return false;
    }
    return true;
  }

  /** What is still open, for the run's result. Undefined when the gate has no complaint. */
  open(): GateVerdict["reason"] | undefined {
    if (!this.active) return undefined;
    if (this.opts.check && this.dirty) return "check_failed";
    if (!this.opts.check && this.rule) {
      if (this.unverified.size) return "unverified_changes";
      if (this.failed) return "failed_command";
    }
    return this.failFirst && this.changedThisRun && !this.redGreen ? "no_failing_test" : undefined;
  }

  private async execCheck(check: string, ctx: GateContext): Promise<CheckRun> {
    const timeoutSec = this.opts.checkTimeoutSec ?? 300;
    const r = await exec(check, { cwd: ctx.cwd, timeoutMs: timeoutSec * 1000, cap: 200_000, spillDir: ctx.spillDir, sandbox: ctx.sandbox, signal: ctx.signal });
    return { command: check, exitCode: r.exitCode, timedOut: r.timedOut, ms: r.ms, tail: r.output.trimEnd().slice(-CHECK_OUTPUT_CAP) };
  }

  private async runCheck(check: string, ctx: GateContext): Promise<GateVerdict> {
    if (!this.dirty) return { pass: true };
    const timeoutSec = this.opts.checkTimeoutSec ?? 300;
    const ran = await this.execCheck(check, ctx);
    if (ran.exitCode === 0 && !ran.timedOut) {
      this.dirty = false;
      this.unverified.clear();
      this.failed = undefined;
      return { pass: true, ran };
    }
    const how = ran.timedOut ? `timed out after ${timeoutSec}s` : `failed with exit code ${ran.exitCode}`;
    return {
      pass: false,
      reason: "check_failed",
      ran,
      message: `You are not finished. The project's check command \`${check}\` ${how}:\n\n${ran.tail}\n\nFix the cause and finish again. Do not weaken the check. If the failure has nothing to do with your change and you cannot fix it, say so plainly in your final reply.`,
    };
  }

  /** Without a check command the gate goes by what the run did. Each complaint is made once. */
  private inspect(): GateVerdict {
    if (this.unverified.size) {
      const files = [...this.unverified].slice(0, 20).join("\n");
      this.unverified.clear();
      this.failed = undefined;
      return {
        pass: false,
        reason: "unverified_changes",
        message: `Before you finish: you changed these files and ran nothing afterwards that could show the change works.\n${files}\n\nRun the tests, the build or the program now, and fix what it shows. If nothing here can run it, say plainly in your final reply that the change is unverified and why.`,
      };
    }
    if (this.failed) {
      const command = this.failed;
      this.failed = undefined;
      return {
        pass: false,
        reason: "failed_command",
        message: `Before you finish: your last command failed and nothing has succeeded since.\n${command}\n\nFix the cause and run it again. If the failure does not matter for the task, say why in your final reply.`,
      };
    }
    return { pass: true };
  }
}
