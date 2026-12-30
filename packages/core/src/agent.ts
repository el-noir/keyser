// The agent loop: call the model, run its tool calls, repeat until it answers without calling a tool.
import type { CheckpointStore, UndoResult } from "./checkpoint.ts";
import type { CompletionGate, GateVerdict } from "./gate.ts";
import { costOf, type Profile } from "./profile.ts";
import type { Sandbox } from "./sandbox.ts";
import { executeCalls, type Tool } from "./tools/index.ts";
import { nullTrace, summarize, type RunStatus, type Summary, type Trace } from "./trace.ts";
import { addUsage, zeroUsage, type Message, type ModelResponse, type Provider, type ToolCall, type ToolResult, type Usage } from "./types.ts";

export interface AgentOptions {
  provider: Provider;
  profile: Profile;
  /** Model name as the user gave it, for the trace. */
  model: string;
  system: string;
  tools: Tool[];
  cwd: string;
  spillDir: string;
  sandbox?: Sandbox;
  /** When set, files are saved before the write and edit tools change them, one checkpoint per turn. */
  checkpoints?: CheckpointStore;
  /** When set, the agent may only finish once the gate accepts the work; see gate.ts. */
  gate?: CompletionGate;
  /** Called when the gate starts looking and again with its verdict, so a screen can show both. */
  onGate?: (verdict: GateVerdict | "checking") => void;
  trace?: Trace;
  /** Most model calls in one run. */
  maxTurns?: number;
  maxCostUsd?: number;
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  onToolCall?: (name: string, input: Record<string, unknown>) => void;
  onToolResult?: (result: ToolResult) => void;
  /**
   * Asked before each call to a tool that changes something. Return true to run it, or a sentence saying why not, which
   * the model is shown. Without this every call runs, which is what a headless run needs.
   */
  approve?: (call: ToolCall) => Promise<true | string>;
}

export interface RunResult {
  status: RunStatus;
  /** The model's final reply. */
  text: string;
  summary: Summary;
  /** Set when the run ended with the gate still unsatisfied: the work is not verified. */
  unverified?: NonNullable<GateVerdict["reason"]>;
  error?: string;
}

const CUT_OFF_TEXT = "Your reply was cut off at the output limit. Continue exactly where you stopped.";
const CUT_OFF_CALL = "This call was not run: your reply hit the output limit before the turn was complete. Send the call again. If the input was large, split the work into smaller calls.";
/** Cut-off turns in a row before the run gives up, so a model that cannot fit its answer does not loop forever. */
const MAX_CUT_OFFS = 3;

export class Agent {
  /** The conversation. Entries are only ever appended. */
  readonly messages: Message[] = [];
  private steering: string[] = [];
  private usage: Usage = zeroUsage();
  private turns = 0;
  private activeMs = 0;
  private trace: Trace;

  constructor(private opts: AgentOptions) {
    this.trace = opts.trace ?? nullTrace;
    this.trace.event("session", {
      model: opts.model,
      profile: opts.profile.id,
      cwd: opts.cwd,
      sandbox: opts.sandbox ? { backend: opts.sandbox.backend, network: opts.sandbox.allowNet, writable: opts.sandbox.writable } : "off",
      system: opts.system,
      tools: opts.tools.map((t) => t.spec),
    });
  }

  /** Queue a message for the model. It is delivered before the next model call, without interrupting a running tool. */
  steer(text: string): void {
    this.steering.push(text);
  }

  /**
   * Restores the files the agent changed in its most recent turn that changed any. The model is told on its next
   * call, so it does not go on believing the undone change is still there. Returns undefined when nothing is left.
   */
  undo(): UndoResult | undefined {
    const result = this.opts.checkpoints?.undo();
    if (!result) return undefined;
    const paths = [...result.restored.map((p) => `${p} (restored)`), ...result.deleted.map((p) => `${p} (deleted, it was new)`)];
    this.trace.event("undo", { checkpoint: result.checkpoint.id, restored: result.restored, deleted: result.deleted });
    this.steer(`The user undid your file changes from ${result.checkpoint.label}. These files are back to how they were before it:\n${paths.join("\n")}\nRead them again before editing.`);
    return result;
  }

  /** Adds tokens a helper spent on this agent's behalf, so the totals, the cost and the cost limit cover them. */
  charge(usage: Usage): void {
    this.usage = addUsage(this.usage, usage);
  }

  private cost(): number | undefined {
    return costOf(this.usage, this.opts.profile);
  }

  private summary(status: RunStatus, startedAt: number, error?: string): Summary {
    return summarize(this.opts.model, status, this.turns, this.usage, this.cost(), this.activeMs + Date.now() - startedAt, error);
  }

  private drainSteering(): void {
    for (const text of this.steering.splice(0)) {
      this.messages.push({ role: "user", text });
      this.trace.event("user", { text, steering: true });
    }
  }

  /**
   * Runs one task to completion. Call again on the same agent to continue the conversation.
   * `signal` stops this run only, so an interactive session can interrupt a turn and carry on.
   */
  async run(task: string, signal?: AbortSignal): Promise<RunResult> {
    const { trace } = this;
    const opts = { ...this.opts, signal: signal && this.opts.signal ? AbortSignal.any([signal, this.opts.signal]) : (signal ?? this.opts.signal) };
    const startedAt = Date.now();
    const maxTurns = opts.maxTurns ?? 200;
    let turnsThisRun = 0;
    let cutOffs = 0;
    let lastText = "";

    const end = (status: RunStatus, error?: string): RunResult => {
      this.closeOpenCalls(status === "aborted" ? "Interrupted by the user before this call finished." : "This call did not finish: the run stopped.");
      const summary = this.summary(status, startedAt, error);
      this.activeMs = summary.duration_ms;
      const unverified = status === "done" ? opts.gate?.open() : undefined;
      trace.event("end", { status, ...(unverified ? { unverified } : {}), ...(error ? { error } : {}) });
      trace.summary(summary);
      return { status, text: lastText, summary, ...(unverified ? { unverified } : {}), ...(error ? { error } : {}) };
    };

    opts.gate?.startRun();
    // What was queued before this message was typed, such as a note sent during an interrupted run or an undo, comes first.
    this.drainSteering();
    this.messages.push({ role: "user", text: task });
    trace.event("user", { text: task });
    trace.summary(this.summary("running", startedAt));

    try {
      for (;;) {
        if (opts.signal?.aborted) return end("aborted");
        if (turnsThisRun >= maxTurns) return end("max_turns");
        const cost = this.cost();
        if (opts.maxCostUsd !== undefined && cost !== undefined && cost >= opts.maxCostUsd) return end("max_cost");
        this.drainSteering();

        const callStarted = Date.now();
        let response: ModelResponse;
        try {
          response = await opts.provider.complete(
            { system: opts.system, tools: opts.tools.map((t) => t.spec), messages: this.messages },
            { signal: opts.signal, onText: opts.onText },
          );
        } catch (err) {
          if (opts.signal?.aborted) return end("aborted");
          throw err;
        }
        this.turns++;
        turnsThisRun++;
        this.usage = addUsage(this.usage, response.usage);
        this.messages.push(response.message);
        if (response.message.text) lastText = response.message.text;
        trace.event("model", {
          turn: this.turns,
          ms: Date.now() - callStarted,
          stop: response.stop,
          model: response.model,
          usage: response.usage,
          text: response.message.text,
          tool_calls: response.message.toolCalls,
          ...(response.detail ? { detail: response.detail } : {}),
        });
        trace.summary(this.summary("running", startedAt));

        const calls = response.message.toolCalls;
        switch (response.stop) {
          case "refusal":
            return end("refusal", response.detail);
          case "pause":
            // The provider paused a long turn. Sending the conversation back as it is resumes it.
            continue;
          case "max_tokens": {
            if (++cutOffs > MAX_CUT_OFFS) return end("error", `The model hit its output limit ${cutOffs} turns in a row.`);
            // A tool call in a cut-off turn may be incomplete, so none of them run. Each still gets a result, as the wire requires.
            if (calls.length) this.pushResults(calls.map((c) => ({ id: c.id, name: c.name, output: CUT_OFF_CALL, isError: true })), 0);
            else this.messages.push({ role: "user", text: CUT_OFF_TEXT });
            continue;
          }
          case "end":
          case "tool_use":
            break;
        }
        cutOffs = 0;

        if (calls.length === 0) {
          // The model is done, unless the user queued something while it worked.
          if (this.steering.length) continue;
          if (opts.gate) {
            opts.onGate?.("checking");
            const verdict = await opts.gate.review({ cwd: opts.cwd, spillDir: opts.spillDir, sandbox: opts.sandbox, signal: opts.signal });
            trace.event("gate", { turn: this.turns, pass: verdict.pass, ...(verdict.reason ? { reason: verdict.reason } : {}) });
            opts.onGate?.(verdict);
            if (!verdict.pass && verdict.message) {
              this.messages.push({ role: "user", text: verdict.message });
              trace.event("user", { text: verdict.message, gate: true });
              continue;
            }
          }
          return end("done");
        }

        for (const c of calls) opts.onToolCall?.(c.name, c.input);
        const toolsStarted = Date.now();
        const declined = await this.askApproval(calls);
        const checkpoints = opts.checkpoints;
        checkpoints?.begin(`turn ${this.turns}`);
        const ran = await executeCalls(calls.filter((c) => !declined.has(c.id)), opts.tools, {
          cwd: opts.cwd, profile: opts.profile, spillDir: opts.spillDir, sandbox: opts.sandbox, signal: opts.signal,
          ...(checkpoints ? { checkpoint: (path: string) => checkpoints.save(path) } : {}),
        });
        // Results go back in the order the model asked, whether a call ran or was declined.
        const results = calls.map((c) => declined.get(c.id) ?? ran.find((r) => r.id === c.id)!);
        this.pushResults(results, Date.now() - toolsStarted);
        if (opts.gate) for (const c of calls) opts.gate.observe(c, results.find((r) => r.id === c.id)!);
      }
    } catch (err) {
      if (opts.signal?.aborted) return end("aborted");
      return end("error", err instanceof Error ? err.message : String(err));
    }
  }

  /** Asks about each call that changes something, one at a time, and returns the ones the user declined. */
  private async askApproval(calls: ToolCall[]): Promise<Map<string, ToolResult>> {
    const declined = new Map<string, ToolResult>();
    if (!this.opts.approve) return declined;
    for (const call of calls) {
      const tool = this.opts.tools.find((t) => t.spec.name === call.name);
      if (!tool || !(tool.asks ?? !tool.readOnly)) continue;
      const answer = await this.opts.approve(call);
      if (answer !== true) declined.set(call.id, { id: call.id, name: call.name, output: `The user declined this call, so it was not run. ${answer}`.trim(), isError: true });
    }
    return declined;
  }

  /** Every tool call needs a result before the next model call. A run that stops in between leaves some without one. */
  private closeOpenCalls(reason: string): void {
    const last = this.messages.at(-1);
    if (last?.role !== "assistant" || last.toolCalls.length === 0) return;
    this.pushResults(last.toolCalls.map((c) => ({ id: c.id, name: c.name, output: reason, isError: true })), 0);
  }

  private pushResults(results: ToolResult[], ms: number): void {
    this.messages.push({ role: "tool", results });
    for (const r of results) {
      this.trace.event("tool", { turn: this.turns, id: r.id, name: r.name, is_error: r.isError, output: r.output, ...(r.images ? { images: r.images.length } : {}), batch_ms: ms });
      this.opts.onToolResult?.(r);
    }
  }
}
