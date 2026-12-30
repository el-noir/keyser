// Findings. The agent proposes one with a proof command and a control command; the harness runs both itself and
// decides. A finding is "confirmed" only when the proof shows the effect, twice, and the control does not. What
// the model says about its own finding never counts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { exec } from "@agent-harness/core/tools/bash.ts";
import { ToolError, type Tool } from "@agent-harness/core/tools/types.ts";
import type { EvidenceLog } from "./evidence.ts";
import { covers, parseTarget, type Scope } from "./scope.ts";

export const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface Finding {
  id: string;
  title: string;
  severity: Severity;
  /** The host, address or URL the finding is about. */
  target: string;
  summary: string;
  impact: string;
  fix: string;
  proof: { command: string; expect: string; control: string };
  status: "confirmed" | "unconfirmed";
  /** Why it was not confirmed, or what was seen when it was. */
  verdict: string;
  /** What the harness saw when it ran the commands, cut to a readable length. */
  observed: { proof: string; control: string };
  time: string;
}

const OUTPUT_KEPT = 3000;
const keep = (text: string) => (text.length > OUTPUT_KEPT ? `${text.slice(0, OUTPUT_KEPT)}\n… ${text.length - OUTPUT_KEPT} more characters` : text);

export function loadFindings(file: string): Finding[] {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Finding[]) : [];
}

function saveFindings(file: string, findings: Finding[]): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(findings, null, 2) + "\n", { mode: 0o600 });
}

/** What the proof must show. A pattern anything would match proves nothing, so those are turned away. */
export function checkExpectation(expect: string): RegExp {
  let pattern: RegExp;
  try {
    pattern = new RegExp(expect, "m");
  } catch {
    throw new ToolError(`"expect" is not a valid regular expression: ${expect}`);
  }
  if (expect.trim().length < 3 || ["", "x", "HTTP/1.1 200 OK", "\n"].every((sample) => pattern.test(sample))) throw new ToolError('"expect" matches anything, so it proves nothing. Give text that only appears when the vulnerability is really triggered, such as data that should have been out of reach.');
  return pattern;
}

/** Decides from the three runs. Kept apart from the running so it can be tested on its own. */
export function judge(pattern: RegExp, proofRuns: string[], control: string): { confirmed: boolean; verdict: string } {
  const hits = proofRuns.filter((out) => pattern.test(out)).length;
  if (hits === 0) return { confirmed: false, verdict: "the expected text did not appear when the proof command was run" };
  if (hits < proofRuns.length) return { confirmed: false, verdict: `the expected text appeared in only ${hits} of ${proofRuns.length} runs of the proof command, so it does not reproduce reliably` };
  if (pattern.test(control)) return { confirmed: false, verdict: "the expected text also appeared when the control command was run, so it does not come from the payload" };
  return { confirmed: true, verdict: `the expected text appeared in ${proofRuns.length} of ${proofRuns.length} runs of the proof command and not in the control` };
}

export interface FindingOptions {
  file: string;
  scope: () => Scope;
  log?: EvidenceLog;
  /** How many requests the scope lock has let through so far. Given only where the lock is in force for commands: there, a proof that sends nothing to a target cannot confirm anything. */
  sent?: () => number;
  /** Told about each finding as it is judged, for the screen. */
  onFinding?: (finding: Finding) => void;
}

export function findingTool(opts: FindingOptions): Tool {
  return {
    readOnly: false,
    spec: {
      name: "finding",
      description:
        "Record a vulnerability in an in-scope target. You give a proof command that triggers it, the text that shows it worked (expect), and a control command: the same request without the payload. The harness runs the proof twice and the control once, in the same locked-down environment as your other commands, and marks the finding confirmed only if expect appears in both proof runs and not in the control. The result tells you which it was. Use it once per distinct vulnerability, after you have worked out a proof that runs on its own from a clean start. A finding that is not confirmed is kept as a lead; improve the proof and record it again under the same title to replace it.",
      schema: {
        type: "object",
        properties: {
          title: { type: "string", description: "A short name, such as: SQL injection in the search parameter" },
          severity: { type: "string", description: `One of: ${SEVERITIES.join(", ")}` },
          target: { type: "string", description: "The in-scope host or URL this is about" },
          summary: { type: "string", description: "What is wrong and how it is triggered, for a developer who will fix it" },
          impact: { type: "string", description: "What an attacker gains" },
          fix: { type: "string", description: "How to fix it" },
          proof_command: { type: "string", description: "One shell command that triggers the vulnerability and prints the evidence. It must work on its own, with no state from earlier commands" },
          expect: { type: "string", description: "A regular expression matching output that appears only when the vulnerability was triggered" },
          control_command: { type: "string", description: "The same command without the payload, or with a harmless value. Its output must not match expect" },
        },
        required: ["title", "severity", "target", "summary", "impact", "fix", "proof_command", "expect", "control_command"],
        additionalProperties: false,
      },
    },
    async run(input, ctx) {
      const text = (key: string) => String(input[key] ?? "").trim();
      for (const key of ["title", "target", "summary", "proof_command", "control_command"]) if (!text(key)) throw new ToolError(`"${key}" is empty.`);
      const severity = text("severity") as Severity;
      if (!SEVERITIES.includes(severity)) throw new ToolError(`severity must be one of: ${SEVERITIES.join(", ")}.`);
      if (text("proof_command") === text("control_command")) throw new ToolError("The control command is the same as the proof command. The control must leave the payload out, so the two can be told apart.");
      const pattern = checkExpectation(text("expect"));
      let target;
      try {
        target = parseTarget(text("target"));
      } catch {
        throw new ToolError(`"${text("target")}" is not a host or URL.`);
      }
      if (!covers(opts.scope(), target.host, target.port)) throw new ToolError(`This finding cannot be recorded: ${text("target")} is not a target of the engagement "${opts.scope().name}".`);

      const run = async (command: string) => {
        const r = await exec(command, { cwd: ctx.cwd, timeoutMs: ctx.profile.bashTimeoutSec * 1000, cap: 20_000, sandbox: ctx.sandbox, signal: ctx.signal });
        return r.timedOut ? `${r.output}\n[timed out]` : r.output;
      };
      const before = opts.sent?.();
      const proofRuns = [await run(text("proof_command")), await run(text("proof_command"))];
      const reached = before === undefined ? undefined : opts.sent!() - before;
      const control = await run(text("control_command"));
      // Text a command prints by itself is not evidence about the target: the proof has to have gone there.
      const { confirmed, verdict } = reached !== undefined && reached < proofRuns.length
        ? { confirmed: false, verdict: reached === 0 ? "the proof command sent nothing to a target, so its output says nothing about the target" : "the proof command reached a target in only one of its two runs" }
        : judge(pattern, proofRuns, control);

      const findings = loadFindings(opts.file);
      const existing = findings.findIndex((f) => f.title.toLowerCase() === text("title").toLowerCase());
      const id = existing >= 0 ? findings[existing]!.id : `F-${findings.reduce((max, f) => Math.max(max, Number(f.id.slice(2)) || 0), 0) + 1}`;
      const finding: Finding = {
        id, title: text("title"), severity, target: text("target"), summary: text("summary"), impact: text("impact"), fix: text("fix"),
        proof: { command: text("proof_command"), expect: text("expect"), control: text("control_command") },
        status: confirmed ? "confirmed" : "unconfirmed", verdict,
        observed: { proof: keep(proofRuns[1]!), control: keep(control) },
        time: new Date().toISOString(),
      };
      if (existing >= 0) findings[existing] = finding;
      else findings.push(finding);
      saveFindings(opts.file, findings);
      opts.log?.add("finding", { id, title: finding.title, severity, target: finding.target, status: finding.status, verdict });
      opts.onFinding?.(finding);
      return confirmed
        ? `Confirmed and recorded as ${id}: ${verdict}.`
        : `Recorded as ${id}, NOT confirmed: ${verdict}. It stays a lead until a proof holds. Do not present it as a vulnerability.\n\nProof output:\n${keep(proofRuns[1]!).slice(0, 800)}\n\nControl output:\n${keep(control).slice(0, 800)}`;
    },
  };
}
