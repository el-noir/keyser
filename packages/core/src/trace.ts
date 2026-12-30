// Trace recording. events.jsonl gets one line per event as it happens; summary.json is rewritten after every model call,
// so a run that is killed from outside still leaves its usage behind.
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Usage } from "./types.ts";

export type RunStatus = "running" | "done" | "max_turns" | "max_cost" | "refusal" | "aborted" | "error";

export interface Summary {
  model: string;
  stop: RunStatus;
  turns: number;
  /** All input tokens, cached ones included. */
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number | null;
  duration_ms: number;
  error?: string;
}

export function summarize(model: string, stop: RunStatus, turns: number, usage: Usage, cost: number | undefined, durationMs: number, error?: string): Summary {
  return {
    model,
    stop,
    turns,
    input_tokens: usage.input + usage.cacheRead + usage.cacheWrite,
    output_tokens: usage.output,
    cache_read_tokens: usage.cacheRead,
    cache_write_tokens: usage.cacheWrite,
    cost_usd: cost === undefined ? null : Math.round(cost * 1e6) / 1e6,
    duration_ms: durationMs,
    ...(error ? { error } : {}),
  };
}

export interface Trace {
  event(type: string, data: Record<string, unknown>): void;
  summary(summary: Summary): void;
}

export const nullTrace: Trace = { event() {}, summary() {} };

export class FileTrace implements Trace {
  private eventsPath: string;
  private summaryPath: string;

  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.eventsPath = join(dir, "events.jsonl");
    this.summaryPath = join(dir, "summary.json");
  }

  event(type: string, data: Record<string, unknown>): void {
    appendFileSync(this.eventsPath, JSON.stringify({ t: new Date().toISOString(), type, ...data }) + "\n");
  }

  summary(summary: Summary): void {
    // Write-then-rename, so a reader never sees a half-written file.
    const tmp = this.summaryPath + ".tmp";
    writeFileSync(tmp, JSON.stringify(summary, null, 2) + "\n");
    renameSync(tmp, this.summaryPath);
  }
}
