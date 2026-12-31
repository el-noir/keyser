// The proof receipt: what a run changed and what shows that the change works, read back from the run's own trace.
// Nothing here is the model's word. Every line comes from a command the harness ran and the exit code it saw.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { badgeMarkdown } from "./badge.ts";
import { onlyLooks } from "@agent-harness/core/proof/gate.ts";

export interface TraceEvent {
  t: string;
  type: string;
  [key: string]: unknown;
}

export interface ReceiptFile {
  path: string;
  status: "new" | "changed" | "removed";
  added?: number;
  removed?: number;
}

export interface Receipt {
  /** "fail-first": a command failed before the change and passed after it. "proved": something that could fail was run after the last change and passed. */
  result: "fail-first" | "proved" | "unverified";
  /** Why the work is unverified, in words. */
  why?: string;
  task: string;
  model: string;
  files: ReceiptFile[];
  /** The command that went from failing to passing, with the step each happened at. */
  proof?: { command: string; failedAt: number; passedAt: number; failure: string };
  /** The project's check command, as the harness itself ran it. */
  check?: { command: string; before?: "failed" | "passed"; after: "failed" | "passed"; seconds: number };
  /** Other commands that could fail, run after the last change. */
  ran: { command: string; passed: boolean }[];
  pictures: number;
  steps: number;
  costUsd: number | null;
  seconds: number;
  time: string;
}

export function readTrace(traceDir: string): TraceEvent[] {
  const file = join(traceDir, "events.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((line) => {
    try {
      return [JSON.parse(line) as TraceEvent];
    } catch {
      return [];
    }
  });
}

interface Call {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

const WHY: Record<string, string> = {
  check_failed: "the check command still fails",
  failed_command: "the last command the agent ran failed",
  unverified_changes: "files were changed and nothing was run afterwards",
  no_failing_test: "no test was seen failing before the change and passing after it",
};

const lastLines = (text: string, n: number) => text.trimEnd().split("\n").slice(-n).join("\n");

/**
 * The receipt for the most recent run in a trace. Undefined when that run changed nothing, or has not ended.
 * `files` replaces the list read from the trace when the caller knows better, as it does with folder snapshots,
 * which also see what commands changed.
 */
export function buildReceipt(events: TraceEvent[], files?: ReceiptFile[]): Receipt | undefined {
  const start = events.findLastIndex((e) => e.type === "user" && !e.steering && !e.gate);
  if (start < 0) return undefined;
  const run = events.slice(start);
  const end = run.find((e) => e.type === "end");
  if (!end) return undefined;
  const session = events.find((e) => e.type === "session");
  const earlier = events.slice(0, start).findLast((e) => e.type === "end");
  const firstTurn = (run.find((e) => e.type === "model")?.turn as number | undefined) ?? 1;
  const step = (turn: unknown) => Number(turn) - firstTurn + 1;

  const results = new Map<string, TraceEvent>();
  for (const e of run) if (e.type === "tool") results.set(String(e.id), e);

  const edited = new Map<string, ReceiptFile>();
  /** Commands that failed, and whether a file changed since. */
  const reds = new Map<string, { at: number; changed: boolean; failure: string }>();
  let proof: Receipt["proof"];
  let ranAfterChange: Receipt["ran"] = [];
  let pictures = 0;

  for (const e of run) {
    if (e.type !== "model") continue;
    for (const call of (e.tool_calls as Call[] | undefined) ?? []) {
      const result = results.get(call.id);
      if (!result) continue;
      const failed = Boolean(result.is_error);
      const output = String(result.output ?? "");
      if (typeof result.images === "number") pictures += result.images;
      if (call.name === "write" || call.name === "edit") {
        if (failed) continue;
        const path = String(call.input.path);
        if (!edited.has(path)) edited.set(path, { path, status: "changed" });
        for (const red of reds.values()) red.changed = true;
        ranAfterChange = [];
      } else if (call.name === "bash") {
        const command = String(call.input.command ?? "").trim();
        if (onlyLooks(command) || call.input.background === true || output.startsWith("The user declined")) continue;
        ranAfterChange.push({ command, passed: !failed });
        if (failed) {
          if (!reds.has(command)) reds.set(command, { at: step(e.turn), changed: false, failure: lastLines(output, 6) });
        } else {
          const red = reds.get(command);
          if (red?.changed) proof ??= { command, failedAt: red.at, passedAt: step(e.turn), failure: red.failure };
        }
      }
    }
  }

  const list = files ?? [...edited.values()];
  // A run that only looked around has nothing to prove.
  if (!list.length) return undefined;

  const baseline = run.find((e) => e.type === "baseline");
  const lastGate = run.findLast((e) => e.type === "gate" && e.ran) as (TraceEvent & { ran?: { command: string; exitCode: number | null; timedOut: boolean; ms: number } }) | undefined;
  let check: Receipt["check"];
  if (lastGate?.ran) {
    const passed = lastGate.ran.exitCode === 0 && !lastGate.ran.timedOut;
    check = { command: lastGate.ran.command, after: passed ? "passed" : "failed", seconds: lastGate.ran.ms / 1000, ...(baseline ? { before: baseline.exitCode === 0 && !baseline.timedOut ? "passed" as const : "failed" as const } : {}) };
  }

  const unverified = typeof end.unverified === "string" ? end.unverified : undefined;
  const lastRan = ranAfterChange.at(-1);
  const checkProof = check?.before === "failed" && check.after === "passed";
  let result: Receipt["result"];
  let why: string | undefined;
  if (end.status !== "done") {
    result = "unverified";
    why = `the run stopped early (${String(end.status).replace("_", " ")})`;
  } else if (unverified) {
    result = "unverified";
    why = WHY[unverified] ?? unverified;
  } else if (proof || checkProof) result = "fail-first";
  else if (check?.after === "passed" || lastRan?.passed) result = "proved";
  else {
    result = "unverified";
    why = lastRan ? WHY.failed_command! : WHY.unverified_changes!;
  }

  const cost = typeof end.cost_usd === "number" ? end.cost_usd - (typeof earlier?.cost_usd === "number" ? earlier.cost_usd : 0) : null;
  const ms = Number(end.duration_ms ?? 0) - Number(earlier?.duration_ms ?? 0);
  return {
    result,
    ...(why ? { why } : {}),
    task: String(run[0]!.text ?? "").trim().split("\n\n").pop()!.split("\n")[0]!.slice(0, 200),
    model: String(session?.model ?? ""),
    files: list,
    ...(proof ? { proof } : {}),
    ...(check ? { check } : {}),
    ran: ranAfterChange.filter((r) => r.command !== proof?.command).slice(-5),
    pictures,
    steps: Number(end.turns ?? 0) - Number(earlier?.turns ?? 0),
    costUsd: cost === null ? null : Math.max(0, Math.round(cost * 1e4) / 1e4),
    seconds: Math.round(ms / 100) / 10,
    time: end.t,
  };
}

const HEADLINE: Record<Receipt["result"], string> = {
  "fail-first": "PROVED, test first",
  proved: "CHECKED",
  unverified: "NOT PROVED",
};

/** The middle result says only what was seen: something passed afterwards. Nothing was seen failing first, so it is not called proof. */
const checkedNote = (r: Receipt) => (r.check?.after === "passed" ? "the check command passed after the change" : "a command passed after the last change, but no test was seen failing first");

const short = (command: string, max = 90) => {
  const line = command.replace(/\s+/g, " ");
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const fileLine = (f: ReceiptFile) => `${f.status === "new" ? "+" : f.status === "removed" ? "-" : "~"} ${f.path}${f.added || f.removed ? `  (+${f.added ?? 0} -${f.removed ?? 0})` : ""}`;

const usage = (r: Receipt) => `${r.costUsd === null ? "" : `$${r.costUsd.toFixed(4)} · `}${r.steps} step${r.steps === 1 ? "" : "s"} · ${r.seconds}s`;

const PLAIN_HEADLINE: Record<Receipt["result"], string> = {
  "fail-first": "PROVED: the problem was shown to exist, and then shown to be gone.",
  proved: "CHECKED: something that could have failed was run after the last change, and it passed.",
  unverified: "NOT PROVED: nothing shows that this change works yet.",
};

const PLAIN_MEANING: Record<Receipt["result"], string[]> = {
  "fail-first": ["This is the strongest proof Keyser gives. It covers the problem that was tested for, and nothing else, so it is still worth trying the thing yourself."],
  proved: ["Nothing the check covers is broken. It does not show that the problem you asked about is gone, because no test of that problem was seen failing first."],
  unverified: ["Treat this as untested. Try it yourself, or ask Keyser to test it. /undo takes the changes back."],
};

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The same receipt in everyday words, for a reader who does not write code. Every line still comes from what was run, not from the model. */
export function receiptPlainRows(r: Receipt): { label: string; lines: string[] }[] {
  const rows: { label: string; lines: string[] }[] = [{ label: "Result", lines: [PLAIN_HEADLINE[r.result]] }];
  const of = (status: ReceiptFile["status"]) => r.files.filter((f) => f.status === status);
  const kinds = [of("changed").length ? `${count(of("changed").length, "file")} changed` : "", of("new").length ? `${count(of("new").length, "new file")}` : "", of("removed").length ? `${count(of("removed").length, "file")} deleted` : ""].filter(Boolean);
  const names = r.files.slice(0, 8).map((f) => `${f.path} (${f.status === "new" ? "new" : f.status === "removed" ? "deleted" : "changed"})`);
  rows.push({ label: "What changed", lines: [kinds.join(", ") || "no files", ...names, ...(r.files.length > 8 ? [`and ${r.files.length - 8} more`] : [])] });
  const how: string[] = [];
  if (r.proof) how.push("A test of the problem failed before the change and passed after it.", `The test was: ${short(r.proof.command, 70)}`);
  if (r.check) how.push(`The project's own check ${r.check.after === "passed" ? "passed" : "FAILED"} after the change${r.check.before ? ` (before the change it ${r.check.before})` : ""}.`, `The check was: ${short(r.check.command, 70)}`);
  if (r.ran.length) {
    const failed = r.ran.filter((c) => !c.passed).length;
    how.push(`${count(r.ran.length, "other command")} ${r.ran.length === 1 ? "was" : "were"} run after the last change: ${failed ? `${failed} FAILED` : r.ran.length === 1 ? "it passed" : "all passed"}.`);
  }
  if (r.pictures) how.push(`${count(r.pictures, "picture")} of the result ${r.pictures === 1 ? "was" : "were"} taken in the browser.`);
  if (!how.length) how.push("Nothing was run after the last change.");
  else how.push("Keyser ran these itself and read the results. None of this is the AI model's own word.");
  rows.push({ label: "How we know", lines: how });
  rows.push({ label: "What it means", lines: [...(r.result === "unverified" && r.why ? [`The reason: ${r.why}.`] : []), ...PLAIN_MEANING[r.result]] });
  const time = r.seconds >= 90 ? `${Math.round(r.seconds / 60)} minutes` : `${Math.round(r.seconds)} seconds`;
  rows.push({ label: "Used", lines: [`${r.costUsd === null ? "" : `$${r.costUsd.toFixed(2)}, `}${count(r.steps, "step")}, ${time}`] });
  return rows;
}

/** The receipt as rows of label and text, for a terminal. `plain` gives it in everyday words. */
export function receiptRows(r: Receipt, plain = false): { label: string; lines: string[] }[] {
  if (plain) return receiptPlainRows(r);
  const rows: { label: string; lines: string[] }[] = [];
  rows.push({ label: "Result", lines: [r.why ? `${HEADLINE[r.result]}: ${r.why}` : r.result === "proved" ? `${HEADLINE.proved}: ${checkedNote(r)}` : HEADLINE[r.result]] });
  const shown = r.files.slice(0, 8).map(fileLine);
  rows.push({ label: "Changed", lines: [...shown, ...(r.files.length > 8 ? [`… and ${r.files.length - 8} more`] : [])] });
  if (r.proof) rows.push({ label: "Proof", lines: [short(r.proof.command), `before the change: failed (step ${r.proof.failedAt})`, `after the change:  passed (step ${r.proof.passedAt})`] });
  if (r.check) rows.push({ label: "Check", lines: [short(r.check.command), `${r.check.before ? `before: ${r.check.before} · ` : ""}after: ${r.check.after} · ${r.check.seconds.toFixed(1)}s, run by the harness itself`] });
  if (r.ran.length) rows.push({ label: "Also ran", lines: r.ran.map((c) => `${c.passed ? "passed" : "FAILED"}  ${short(c.command, 80)}`) });
  if (r.pictures) rows.push({ label: "Pictures", lines: [`${r.pictures} screenshot${r.pictures === 1 ? "" : "s"} taken in the browser`] });
  rows.push({ label: "Used", lines: [usage(r)] });
  return rows;
}

export function receiptText(r: Receipt, plain = false): string {
  const rows = receiptRows(r, plain);
  const width = Math.max(...rows.map((row) => row.label.length));
  return ["Receipt", ...rows.flatMap((row) => row.lines.map((line, i) => `  ${(i ? "" : row.label).padEnd(width)}  ${line}`))].join("\n");
}

/** The receipt as Markdown, to paste into a pull request. Proved work ends with its badge unless `badge` is false. */
export function receiptMarkdown(r: Receipt, badge = true): string {
  const out = [`### Proof receipt: ${HEADLINE[r.result]}${r.why ? ` (${r.why})` : r.result === "proved" ? ` (${checkedNote(r)})` : ""}`, "", `**Task:** ${r.task}`, "", "**Changed**", "", ...r.files.map((f) => `- \`${f.path}\` ${f.status}${f.added || f.removed ? ` (+${f.added ?? 0} -${f.removed ?? 0})` : ""}`), ""];
  if (r.proof) out.push("**Proof**", "", "```", `$ ${r.proof.command}`, "```", "", `- Before the change: **failed** (step ${r.proof.failedAt})`, "", "  ```", ...r.proof.failure.split("\n").map((l) => `  ${l}`), "  ```", `- After the change: **passed** (step ${r.proof.passedAt})`, "");
  if (r.check) out.push(`**Check:** \`${r.check.command}\` ${r.check.before ? `was ${r.check.before} before and ` : ""}${r.check.after} after, run by the harness (${r.check.seconds.toFixed(1)}s)`, "");
  if (r.ran.length) out.push("**Also ran**", "", ...r.ran.map((c) => `- ${c.passed ? "passed" : "**failed**"}: \`${c.command.replace(/\s+/g, " ")}\``), "");
  out.push(`_${r.model} · ${usage(r)} · ${r.time}_`, "");
  if (badge && badgeMarkdown(r.result)) out.push(badgeMarkdown(r.result), "");
  return out.join("\n");
}

/** Saves the receipt beside the trace, as JSON and as Markdown. */
export function saveReceipt(traceDir: string, r: Receipt): void {
  writeFileSync(join(traceDir, "receipt.json"), JSON.stringify(r, null, 2) + "\n");
  writeFileSync(join(traceDir, "receipt.md"), receiptMarkdown(r));
}
