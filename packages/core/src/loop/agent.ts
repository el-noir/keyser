// The agent loop: call the model, run its tool calls, repeat until it answers without calling a tool.
import type { CheckpointStore, UndoResult } from "../proof/checkpoint.ts";
import { askModel, type Patience, type Retry } from "./ask.ts";
import { COMPACT_REQUEST, COMPACT_SYSTEM, compacted, forgetThoughts, isOverflow, renderTranscript } from "./compact.ts";
import { FAIL_FIRST_NOTE, type CompletionGate, type GateVerdict } from "../proof/gate.ts";
import { costOf, type Profile } from "../model/profile.ts";
import type { Sandbox } from "../sandbox/sandbox.ts";
import { executeCalls, tidyCalls, type Tool } from "../tools/index.ts";
import { nullTrace, summarize, type RunStatus, type Summary, type Trace } from "../trace.ts";
import { addUsage, zeroUsage, type Activity, type Message, type ModelResponse, type Provider, type ToolCall, type ToolResult, type Usage } from "../types.ts";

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
  /**
   * Called when a run starts and before each batch of tool calls that can change something, with the length of the
   * conversation at that moment. A session snapshots the folder here, so any step can be undone.
   */
  onStep?: (step: { kind: "run" | "tools"; turn: number; messages: number; label: string }) => Promise<void> | void;
  trace?: Trace;
  /** Most model calls in one run. */
  maxTurns?: number;
  maxCostUsd?: number;
  /** Told when a task passes four fifths of its budget, and when it is stopped at it. */
  onBudget?: (event: { kind: "warning" | "stopped"; spentUsd: number; budgetUsd: number }) => void;
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  /** Called when the model is asked, and as it starts to reason or to write a tool call. */
  onActivity?: (activity: Activity) => void;
  onToolCall?: (name: string, input: Record<string, unknown>) => void;
  onToolResult?: (result: ToolResult) => void;
  /** Called when the earlier conversation is about to be summarised to make room, and again with the result. */
  onCompact?: (result: CompactResult | "working") => void;
  /** Called when an answer was lost on the way, before the wait for the next try, so a screen can say so and take back what it showed of it. */
  onRetry?: (retry: Retry) => void;
  /** How long to keep trying to get an answer, in seconds the computer is awake. 15 minutes unless set. */
  patienceSeconds?: number;
  /**
   * Asked before each call to a tool that changes something. Return true to run it, or a sentence saying why not, which
   * the model is shown. Without this every call runs, which is what a headless run needs.
   */
  approve?: (call: ToolCall) => Promise<true | string>;
}

/** What a compaction did. Token counts are the provider's own where it gave them. */
export interface CompactResult {
  /** False when there was too little to summarise or the model returned no notes; the conversation is then unchanged. */
  done: boolean;
  /** Tokens the conversation took before, as last reported by the provider. 0 when not known. */
  before: number;
  messagesBefore: number;
  error?: string;
}

/** The share of the room left for input at which the earlier conversation is summarised. */
const COMPACT_AT = 0.8;
/** How much a conversation has to grow before it is summarised again. In a small window the rest may fill most of it. */
const GROWN = 1.25;
/** Most letters of what the person wrote last that go through a summary word for word. */
const KEPT_WORDS = 8000;

/** What travels in front of the first message. `rules` hold for the whole conversation, `files` is how the folder looks now. */
export interface Front {
  rules: string;
  files: string;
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
/** The same for a provider that keeps pausing. */
const MAX_PAUSES = 30;
/** The same for a model that answers with nothing at all. */
const MAX_EMPTY = 3;
/** The same step with the same result this many times in a row draws a warning to the model, and twice as many ends the run. */
const STUCK_FAILING = 3;
const STUCK_SAME = 8;
const EMPTY_NOTE = "Your last reply was empty: no text and no tool call. If the task is finished, say so and sum up what was done. If it is not, carry on with the next step.";
const STUCK_NOTE = "You have made the same call several times in a row and got the same result each time. Repeating it will not change the outcome. Try a different approach, or stop and tell the user what is blocking you.";
const BUDGET_NOTE = "This task has used four fifths of the budget the user set for it, and it will be stopped when the budget is reached. Wrap up now: finish the change you are in the middle of, leave the files in a working state, run the check that shows it works if one fits, and then reply with what is done and what is left. Do not start anything new.";

export class Agent {
  /** The conversation. Entries are only ever appended. */
  readonly messages: Message[] = [];
  private steering: { text: string; note: boolean }[] = [];
  private usage: Usage = zeroUsage();
  private turns = 0;
  /** Tokens the last model call read and wrote: how full the conversation is. */
  private contextTokens = 0;
  private compactFailed = false;
  /** Tokens the conversation began with after the last summary. Unknown until the next answer. */
  private floor?: number = 0;
  /** How many tokens the model can read at once, where that is known. */
  private window: number | undefined;
  private activeMs = 0;
  private trace: Trace;

  constructor(private opts: AgentOptions) {
    this.trace = opts.trace ?? nullTrace;
    this.window = opts.profile.contextWindow;
    this.trace.event("session", {
      model: opts.model,
      profile: opts.profile.id,
      cwd: opts.cwd,
      sandbox: opts.sandbox ? { backend: opts.sandbox.backend, network: opts.sandbox.allowNet, writable: opts.sandbox.writable } : "off",
      system: opts.system,
      tools: opts.tools.map((t) => t.spec),
    });
  }

  /** The most one task may cost, in US dollars. The session can change it between tasks. Has no effect for a model with no known price. */
  budgetUsd: number | undefined;
  /** What each file held when the model last read or wrote it. */
  private seen = new Map<string, string>();

  /** Queue a message for the model. It is delivered before the next model call, without interrupting a running tool. `note` is for one the person did not write. */
  steer(text: string, note = false): void {
    this.steering.push({ text, note });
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
    this.steer(`The user undid your file changes from ${result.checkpoint.label}. These files are back to how they were before it:\n${paths.join("\n")}\nRead them again before editing.`, true);
    return result;
  }

  /**
   * Takes the conversation back to an earlier length, as recorded by `onStep` at the start of a run. The files are
   * the caller's to restore. Returns false when that point no longer exists, as after a summary replaced it.
   */
  rewindTo(length: number): boolean {
    if (length < 0 || length > this.messages.length || (length > 0 && this.messages[length]?.role !== "user")) return false;
    this.messages.length = length;
    this.steering = [];
    this.trace.event("rewind", { messages: length });
    return true;
  }

  /** Adds tokens a helper spent on this agent's behalf, so the totals, the cost and the cost limit cover them. */
  charge(usage: Usage): void {
    this.usage = addUsage(this.usage, usage);
  }

  /**
   * Replaces the conversation with notes the model writes from it. The request is a fresh one that carries the
   * conversation as text, so it works whatever the conversation holds and even when it is already too long to send.
   */
  async compact(signal?: AbortSignal): Promise<CompactResult> {
    const { provider } = this.opts;
    const before = { before: this.contextTokens, messagesBefore: this.messages.length };
    if (this.messages.length < 2) {
      this.opts.onCompact?.({ done: false, ...before });
      return { done: false, ...before };
    }
    this.opts.onCompact?.("working");
    let result: CompactResult;
    try {
      // About three characters to a token, and room left for the notes themselves.
      let budget = Math.max(6000, this.readable(this.window ?? 150_000) * 3 * 0.7);
      let notes = "";
      for (let tries = 1; ; tries++) {
        try {
          const response = await askModel(
            provider,
            { system: COMPACT_SYSTEM, tools: [], messages: [{ role: "user", text: `<transcript>\n${renderTranscript(this.messages, budget)}\n</transcript>\n\n${COMPACT_REQUEST}` }] },
            { signal: signal ?? this.opts.signal },
            this.patience(),
          );
          this.usage = addUsage(this.usage, response.usage);
          notes = response.message.text.trim();
          // An empty answer is often a stumble. One more try costs less than going on without room.
          if (notes.length >= 40 || tries > 1) break;
        } catch (err) {
          // Even this was too long: the guess at the model's size was too high. Less of the middle goes in.
          if (!isOverflow(err) || budget < 10_000) throw err;
          budget /= 2;
        }
      }
      if (notes.length < 40) result = { done: false, ...before, error: "the model returned no notes" };
      else {
        this.messages.splice(0, this.messages.length, compacted(this.messages, notes, Math.min(KEPT_WORDS, this.window ?? KEPT_WORDS)));
        this.contextTokens = 0;
        this.floor = undefined;
        result = { done: true, ...before };
      }
    } catch (err) {
      if ((signal ?? this.opts.signal)?.aborted) throw err;
      result = { done: false, ...before, error: err instanceof Error ? err.message : String(err) };
    }
    this.trace.event("compact", { ...result });
    this.opts.onCompact?.(result);
    return result;
  }

  /** How lost answers are treated, the same for the work itself and for the notes that replace it. */
  private patience(onRetry?: () => void): Patience {
    return {
      seconds: this.opts.patienceSeconds,
      worked: this.messages.some((m) => m.role === "assistant"),
      onRetry: (retry, trouble, error) => {
        onRetry?.();
        this.trace.event("retry", { trouble, attempt: retry.attempt, wait_ms: Math.round(retry.waitMs), took_back: retry.takeBack, error });
        this.opts.onRetry?.(retry);
      },
      onLost: (usage) => (this.usage = addUsage(this.usage, usage)),
    };
  }

  /** True when the next call would leave too little room, going by what the last one used. */
  private nearLimit(): boolean {
    return this.window !== undefined && this.contextTokens > Math.max(this.readable(this.window) * COMPACT_AT, (this.floor ?? 0) * GROWN);
  }

  /** What a conversation may grow to when the answer needs room as well. In a small window the answer gets a quarter. */
  private readable = (window: number) => window - Math.min(this.opts.profile.maxOutputTokens, window / 4);

  private cost(): number | undefined {
    return costOf(this.usage, this.opts.profile);
  }

  private summary(status: RunStatus, startedAt: number, error?: string): Summary {
    return summarize(this.opts.model, status, this.turns, this.usage, this.cost(), this.activeMs + Date.now() - startedAt, error);
  }

  private drainSteering(): void {
    for (const { text, note } of this.steering.splice(0)) {
      this.messages.push({ role: "user", text, ...(note ? {} : { typed: text, during: true }) });
      this.trace.event("user", { text, steering: true });
    }
  }

  /**
   * Runs one task to completion. Call again on the same agent to continue the conversation.
   * `signal` stops this run only, so an interactive session can interrupt a turn and carry on.
   * `front` goes with the first message of a conversation.
   */
  async run(task: string, signal?: AbortSignal, front?: Front): Promise<RunResult> {
    const { trace } = this;
    const opts = { ...this.opts, signal: signal && this.opts.signal ? AbortSignal.any([signal, this.opts.signal]) : (signal ?? this.opts.signal) };
    const startedAt = Date.now();
    // Unattended runs get a high ceiling; a session someone is watching passes Infinity and relies on the stuck guard.
    const maxTurns = opts.maxTurns ?? 1000;
    let lastStep = "";
    let repeats = 0;
    let turnsThisRun = 0;
    let cutOffs = 0;
    /** Empty answers in a row. The model was told after each. */
    let empty = 0;
    // One failed summary is enough for a task, and the next task may find the cause gone.
    this.compactFailed = false;
    const costAtStart = this.cost() ?? 0;
    let warned = false;
    let lastText = "";

    const end = (status: RunStatus, error?: string): RunResult => {
      this.closeOpenCalls(status === "aborted" ? "Not run: the work was interrupted before this call." : "This call did not finish: the run stopped.");
      // What was typed and not delivered yet is part of the conversation too, and is saved with it.
      this.drainSteering();
      const summary = this.summary(status, startedAt, error);
      this.activeMs = summary.duration_ms;
      const unverified = status === "done" ? opts.gate?.open() : undefined;
      const proof = opts.gate?.proof;
      trace.event("end", { status, turns: this.turns, cost_usd: summary.cost_usd, duration_ms: summary.duration_ms, ...(proof ? { proof } : {}), ...(unverified ? { unverified } : {}), ...(error ? { error } : {}) });
      trace.summary(summary);
      return { status, text: lastText, summary, ...(unverified ? { unverified } : {}), ...(error ? { error } : {}) };
    };

    opts.gate?.startRun();
    // Recording the folder takes a moment, and nothing can change it before the first tool runs, so the model is
    // asked meanwhile. Whatever could change the folder waits for the record, and so does the end of the run.
    const recorded = Promise.resolve(opts.onStep?.({ kind: "run", turn: this.turns, messages: this.messages.length, label: task })).then(() => undefined, (e: unknown) => e);
    const afterRecord = async () => {
      const failed = await recorded;
      if (failed) throw failed;
    };
    // What was queued before this message was typed, such as a note sent during an interrupted run or an undo, comes first.
    this.drainSteering();
    const failFirst = opts.gate?.failFirst ?? false;
    const text = [front?.rules, front?.files, failFirst && FAIL_FIRST_NOTE, task].filter(Boolean).join("\n\n");
    this.messages.push({ role: "user", text, typed: task, ...(front?.rules ? { rules: front.rules } : {}) });
    trace.event("user", { text, typed: task, ...(failFirst ? { fail_first: true } : {}) });
    trace.summary(this.summary("running", startedAt));

    try {
      // With fail-first and a check command, the check's state before any work is the "before" of the proof.
      if (opts.gate?.failFirst) await afterRecord();
      const before = await opts.gate?.baseline({ cwd: opts.cwd, spillDir: opts.spillDir, sandbox: opts.sandbox, signal: opts.signal });
      if (before) trace.event("baseline", { ...before });
      for (;;) {
        if (opts.signal?.aborted) return end("aborted");
        if (turnsThisRun >= maxTurns) return end("max_turns");
        const cost = this.cost();
        if (opts.maxCostUsd !== undefined && cost !== undefined && cost >= opts.maxCostUsd) {
          opts.onBudget?.({ kind: "stopped", spentUsd: cost, budgetUsd: opts.maxCostUsd });
          return end("max_cost");
        }
        // The budget is for this task alone. Near it the model is told to wrap up, so the stop does not land mid-change.
        const budget = this.budgetUsd;
        const spent = cost === undefined ? undefined : cost - costAtStart;
        if (budget !== undefined && spent !== undefined) {
          if (spent >= budget) {
            trace.event("budget", { kind: "stopped", spent_usd: spent, budget_usd: budget });
            opts.onBudget?.({ kind: "stopped", spentUsd: spent, budgetUsd: budget });
            return end("max_cost");
          }
          if (!warned && spent >= budget * 0.8) {
            warned = true;
            this.steer(BUDGET_NOTE, true);
            trace.event("budget", { kind: "warning", spent_usd: spent, budget_usd: budget });
            opts.onBudget?.({ kind: "warning", spentUsd: spent, budgetUsd: budget });
          }
        }
        this.drainSteering();
        // One failed attempt is not repeated before every step: the provider's own refusal is the next trigger.
        if (this.nearLimit() && !this.compactFailed) this.compactFailed = !(await this.compact(opts.signal)).done;

        const callStarted = Date.now();
        let response: ModelResponse;
        let heard = "";
        const send = () =>
          askModel(
            opts.provider,
            { system: opts.system, tools: opts.tools.map((t) => t.spec), messages: this.messages },
            {
              signal: opts.signal,
              onText: (text) => {
                heard += text;
                opts.onText?.(text);
              },
              onActivity: opts.onActivity,
            },
            this.patience(() => (heard = "")),
          );
        try {
          opts.onActivity?.({ kind: "waiting" });
          response = await send().catch(async (err) => {
            // Refused as too long, where the size was not known or was guessed too high: summarise and ask once more.
            if (opts.signal?.aborted || !(forgetThoughts(err, this.messages) || (isOverflow(err) && (await this.compact(opts.signal)).done))) throw err;
            return send();
          });
        } catch (err) {
          // The answer that was being written when the run ended stays in the conversation, as far as it got.
          if (heard.trim()) this.messages.push({ role: "assistant", text: heard.trimEnd(), toolCalls: [] });
          if (!opts.signal?.aborted) throw err;
          return end("aborted");
        }
        this.turns++;
        turnsThisRun++;
        this.usage = addUsage(this.usage, response.usage);
        this.window = response.window ?? this.window;
        const read = response.usage.input + response.usage.cacheRead + response.usage.cacheWrite;
        this.contextTokens = read + response.usage.output;
        this.floor ??= read;
        // A turn with nothing in it is not kept: most providers refuse a conversation that holds one.
        const nothing = !response.message.text.trim() && !response.message.toolCalls.length;
        if (!nothing || response.stop === "pause") this.messages.push(response.message);
        if (response.message.text) lastText = response.message.text;
        tidyCalls(response.message.toolCalls, opts.tools);
        trace.event("model", {
          turn: this.turns, ms: Date.now() - callStarted, stop: response.stop, model: response.model, usage: response.usage,
          text: response.message.text, tool_calls: response.message.toolCalls, ...(response.detail ? { detail: response.detail } : {}),
        });
        trace.summary(this.summary("running", startedAt));

        const calls = response.message.toolCalls;
        switch (response.stop) {
          case "refusal":
            return end("refusal", response.detail);
          case "pause":
            // The provider paused a long turn. Sending the conversation back as it is resumes it.
            if (++cutOffs > MAX_PAUSES) return end("error", `The provider paused the answer ${cutOffs} times in a row without finishing it.`);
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

        // Nothing at all is not "done". The model is told and asked again, since the same question may get the same silence.
        if (nothing) {
          if (++empty > MAX_EMPTY) return end("error", `The model sent an empty answer ${empty} times in a row, so the work is not known to be finished. What was done so far is kept. Type "continue", or choose another model.`);
          // The note is there already when the last answer was empty too.
          if (empty === 1) this.messages.push({ role: "user", text: EMPTY_NOTE });
          trace.event("retry", { trouble: "empty", attempt: empty, wait_ms: 0, took_back: heard.length });
          opts.onRetry?.({ why: "The model sent an empty answer.", line: "The model sent an empty answer. Asking it again.", attempt: empty, waitMs: 0, takeBack: heard.length });
          continue;
        }
        empty = 0;

        if (calls.length === 0) {
          // The model is done, unless the user queued something while it worked. The record is waited for first, so
          // that nothing typed while it finishes is left unanswered.
          await recorded;
          if (this.steering.length) continue;
          if (opts.gate?.active) {
            await afterRecord();
            opts.onGate?.("checking");
            const verdict = await opts.gate.review({ cwd: opts.cwd, spillDir: opts.spillDir, sandbox: opts.sandbox, signal: opts.signal });
            trace.event("gate", { turn: this.turns, pass: verdict.pass, ...(verdict.reason ? { reason: verdict.reason } : {}), ...(verdict.ran ? { ran: verdict.ran } : {}) });
            opts.onGate?.(verdict);
            if (!verdict.pass && verdict.message) {
              this.messages.push({ role: "user", text: verdict.message });
              trace.event("user", { text: verdict.message, gate: true });
              continue;
            }
            // Something may have been typed while the check ran.
            if (this.steering.length) continue;
          }
          return end("done");
        }

        for (const c of calls) opts.onToolCall?.(c.name, c.input);
        const toolsStarted = Date.now();
        const declined = await this.askApproval(calls, opts.signal);
        await afterRecord();
        const checkpoints = opts.checkpoints;
        checkpoints?.begin(`turn ${this.turns}`);
        if (opts.onStep && calls.some((c) => !declined.has(c.id) && opts.tools.find((t) => t.spec.name === c.name)?.readOnly === false)) {
          await opts.onStep({ kind: "tools", turn: this.turns, messages: this.messages.length, label: calls.map((c) => (c.name === "bash" ? `run ${String(c.input.command ?? "").replace(/\s+/g, " ").slice(0, 60)}` : typeof c.input.path === "string" ? `${c.name} ${c.input.path}` : c.name)).join(", ") });
        }
        const ran = await executeCalls(calls.filter((c) => !declined.has(c.id)), opts.tools, {
          cwd: opts.cwd, profile: opts.profile, spillDir: opts.spillDir, sandbox: opts.sandbox, signal: opts.signal, seen: this.seen,
          ...(checkpoints ? { checkpoint: (path: string) => checkpoints.save(path) } : {}),
        });
        // Results go back in the order the model asked, whether a call ran or was declined.
        const results = calls.map((c) => declined.get(c.id) ?? ran.find((r) => r.id === c.id)!);
        this.pushResults(results, Date.now() - toolsStarted);
        // A model that makes the same calls and gets the same results is going nowhere. It is told once, then stopped,
        // so a run without a turn limit cannot spend without end.
        const step = JSON.stringify([calls.map((c) => [c.name, c.input]), results.map((r) => [r.isError, r.output])]);
        repeats = step === lastStep ? repeats + 1 : 1;
        lastStep = step;
        const limit = results.every((r) => r.isError) ? STUCK_FAILING : STUCK_SAME;
        if (repeats === limit) {
          this.steer(STUCK_NOTE, true);
          trace.event("stuck", { kind: "warning", repeats });
        } else if (repeats >= limit * 2) {
          trace.event("stuck", { kind: "stopped", repeats });
          return end("error", `Stopped because the agent repeated the same step ${repeats} times with the same result (${calls.map((c) => c.name).join(", ")}). Nothing more was spent on it. Tell it what to try instead, or type "continue".`);
        }
        // A command that was stopped has not failed, and the model should not be sent back to it later.
        if (opts.gate) for (const [i, c] of calls.entries()) if (!opts.signal?.aborted || !results[i]!.isError) opts.gate.observe(c, results[i]!);
      }
    } catch (err) {
      if (opts.signal?.aborted) return end("aborted");
      return end("error", err instanceof Error ? err.message : String(err));
    } finally {
      await recorded.then(() => this.drainSteering()); // Typed while the record was still being finished.
    }
  }

  /** Asks about each call that changes something, one at a time, and returns the ones the user declined. After a stop nobody is asked. */
  private async askApproval(calls: ToolCall[], signal?: AbortSignal): Promise<Map<string, ToolResult>> {
    const declined = new Map<string, ToolResult>();
    if (!this.opts.approve) return declined;
    for (const call of calls) {
      const tool = this.opts.tools.find((t) => t.spec.name === call.name);
      if (signal?.aborted || !tool || !(tool.asks ?? !tool.readOnly)) continue;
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
