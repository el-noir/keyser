// The completion gate. When the model says it is done, the gate looks at what the run actually did before the
// harness accepts that. If the work is unverified it sends the model back with the reason, a bounded number of
// times. It costs nothing on runs that change nothing, and it only ever appends to the conversation.
import type { Sandbox } from "./sandbox.ts";
import { exec } from "./tools/bash.ts";
import { headTail } from "./tools/output.ts";
import type { ToolCall, ToolResult } from "./types.ts";

export interface GateOptions {
  /** A command that must pass before the agent may finish, such as the project's test command. */
  check?: string;
  /** Default 300. */
  checkTimeoutSec?: number;
  /** Most times one run is sent back. Default 3. After that the run ends and is reported as unverified. */
  maxPushbacks?: number;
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
  reason?: "unverified_changes" | "failed_command" | "check_failed";
  /** What the model is told when it is sent back. */
  message?: string;
}

/** Commands that look at things without proving anything works. Running one after an edit is not verification. */
const LOOKING = /^(ls|dir|cat|type|head|tail|wc|pwd|cd|echo|printf|true|which|where|stat|tree|file|grep|rg|find|sort|uniq|cut|sed -n|git (status|diff|log|show|branch|blame)|get-childitem|get-content|select-string)(\s|$)/i;

export function onlyLooks(command: string): boolean {
  return command.split(/&&|\|\||[;|\n]/).map((part) => part.trim()).filter(Boolean).every((part) => LOOKING.test(part));
}

const CHECK_OUTPUT_CAP = 6000;

export class CompletionGate {
  /** Files changed since the last command that could have verified them. */
  private unverified = new Set<string>();
  private failed: string | undefined;
  /** True when something changed since the check command last passed. */
  private dirty = false;
  private pushbacks = 0;

  constructor(private opts: GateOptions = {}) {}

  /** Called at the start of each run. What earlier runs left unverified still counts. */
  startRun(): void {
    this.pushbacks = 0;
  }

  /** Called with every tool call and its result, in order. */
  observe(call: ToolCall, result: ToolResult): void {
    if (call.name === "write" || call.name === "edit") {
      if (result.isError) return;
      this.unverified.add(String(call.input.path));
      this.dirty = true;
    } else if (call.name === "bash") {
      const command = String(call.input.command ?? "");
      // Starting something in the background proves nothing yet, whichever way it goes later.
      if (onlyLooks(command) || call.input.background === true || result.output.startsWith("The user declined")) return;
      this.dirty = true;
      if (result.isError) {
        this.failed = command;
      } else {
        this.unverified.clear();
        this.failed = undefined;
      }
    }
  }

  /** Called when the model stops without a tool call. */
  async review(ctx: GateContext): Promise<GateVerdict> {
    if (this.pushbacks >= (this.opts.maxPushbacks ?? 3)) return { pass: true };
    const verdict = this.opts.check ? await this.runCheck(this.opts.check, ctx) : this.inspect();
    if (!verdict.pass) this.pushbacks++;
    return verdict;
  }

  /** What is still open, for the run's result. Undefined when the gate has no complaint. */
  open(): GateVerdict["reason"] | undefined {
    if (this.opts.check) return this.dirty ? "check_failed" : undefined;
    return this.unverified.size ? "unverified_changes" : this.failed ? "failed_command" : undefined;
  }

  private async runCheck(check: string, ctx: GateContext): Promise<GateVerdict> {
    if (!this.dirty) return { pass: true };
    const timeoutSec = this.opts.checkTimeoutSec ?? 300;
    const r = await exec(check, { cwd: ctx.cwd, timeoutMs: timeoutSec * 1000, cap: 200_000, spillDir: ctx.spillDir, sandbox: ctx.sandbox, signal: ctx.signal });
    if (r.exitCode === 0 && !r.timedOut) {
      this.dirty = false;
      this.unverified.clear();
      this.failed = undefined;
      return { pass: true };
    }
    const text = r.output.trimEnd();
    const { head, tail, omitted } = text.length > CHECK_OUTPUT_CAP ? headTail(text, CHECK_OUTPUT_CAP) : { head: text, tail: "", omitted: 0 };
    const output = omitted ? `${head}\n[... ${omitted} characters omitted ...]\n${tail}` : head;
    const how = r.timedOut ? `timed out after ${timeoutSec}s` : `failed with exit code ${r.exitCode}`;
    return {
      pass: false,
      reason: "check_failed",
      message: `You are not finished. The project's check command \`${check}\` ${how}:\n\n${output}\n\nFix the cause and finish again. Do not weaken the check. If the failure has nothing to do with your change and you cannot fix it, say so plainly in your final reply.`,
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
