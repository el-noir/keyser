// Findings. The agent proposes one with a proof command and a control command; the harness runs both itself and
// decides. A finding is "confirmed" only when the proof shows the effect, twice, and the control does not. What
// the model says about its own finding never counts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { exec } from "@agent-harness/core/tools/bash.ts";
import { ToolError, type Tool } from "@agent-harness/core/tools/types.ts";
import { CALLBACK_MARK, type CallbackHit, type CallbackListener } from "./callback.ts";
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
  /** For a finding proved by callback: the calls the harness's own listener received during each proof run. */
  callbacks?: { from: string; t: string; method: string; path: string }[];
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

/** How long the target gets to call back after a proof command ends, unless the finding says otherwise. */
export const CALLBACK_WAIT_SEC = 10;
export const CALLBACK_WAIT_MAX_SEC = 120;

/**
 * Decides a finding proved by callback. `held` says whether the agent's own commands were kept away from the
 * listener: where they were not, a call proves nothing about the target, because the proof command could have made it.
 */
export function judgeCallback(proofHits: CallbackHit[][], controlHits: CallbackHit[], held: boolean): { confirmed: boolean; verdict: string } {
  const called = proofHits.filter((hits) => hits.length).length;
  if (called === 0) return { confirmed: false, verdict: "the target did not call back during either run of the proof command" };
  if (called < proofHits.length) return { confirmed: false, verdict: `the target called back in only ${called} of ${proofHits.length} runs of the proof command, so it does not reproduce reliably` };
  if (controlHits.length) return { confirmed: false, verdict: "the target also called back during the control command, so the call does not come from the payload" };
  const from = [...new Set(proofHits.flat().map((h) => h.from))].join(", ");
  if (!held) return { confirmed: false, verdict: `a call arrived from ${from} in both runs and not in the control, but on this system nothing stops the proof command from making that call itself, so it cannot count as proof. Confirm it where the scope lock holds commands (Linux or macOS)` };
  return { confirmed: true, verdict: `the target called the harness's own listener from ${from} in ${proofHits.length} of ${proofHits.length} runs of the proof command and not in the control` };
}

export interface FindingOptions {
  file: string;
  scope: () => Scope;
  log?: EvidenceLog;
  /** How many requests the scope lock has let through so far. Given only where the lock is in force for commands: there, a proof that sends nothing to a target cannot confirm anything. */
  sent?: () => number;
  /** The harness's listener, for findings proved by the target calling back. Absent where the targets cannot reach this machine. */
  callback?: CallbackListener;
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
          expect: { type: "string", description: "A regular expression matching output that appears only when the vulnerability was triggered. May be left out only for a proof by callback" },
          control_command: { type: "string", description: "The same command without the payload, or with a harmless value. Its output must not match expect" },
          ...(opts.callback ? { callback_wait_sec: { type: "integer" as const, description: `For a proof by callback: how many seconds the target gets to call back after each command ends. ${CALLBACK_WAIT_SEC} unless given, ${CALLBACK_WAIT_MAX_SEC} at most` } } : {}),
        },
        required: ["title", "severity", "target", "summary", "impact", "fix", "proof_command", "control_command"],
        additionalProperties: false,
      },
    },
    async run(input, ctx) {
      const text = (key: string) => String(input[key] ?? "").trim();
      for (const key of ["title", "target", "summary", "proof_command", "control_command"]) if (!text(key)) throw new ToolError(`"${key}" is empty.`);
      const severity = text("severity") as Severity;
      if (!SEVERITIES.includes(severity)) throw new ToolError(`severity must be one of: ${SEVERITIES.join(", ")}.`);
      if (text("proof_command") === text("control_command")) throw new ToolError("The control command is the same as the proof command. The control must leave the payload out, so the two can be told apart.");
      // A proof by callback carries the mark where the target needs an address to call. The harness fills it in.
      const byCallback = text("proof_command").includes(CALLBACK_MARK);
      if (byCallback && !opts.callback) throw new ToolError(`${CALLBACK_MARK} cannot be used in this engagement: the harness has no address the targets can reach. The user can give one with: keyser scope set ... --callback <this machine's address>`);
      if (!byCallback && text("control_command").includes(CALLBACK_MARK)) throw new ToolError(`The control command has ${CALLBACK_MARK} and the proof command does not. The mark belongs in both, or in neither.`);
      if (byCallback && !text("control_command").includes(CALLBACK_MARK)) throw new ToolError(`For a proof by callback the control command needs ${CALLBACK_MARK} too, placed where it should NOT make the target call: in a parameter that is not vulnerable, or without the syntax that triggers the flaw. That is what tells a real flaw from a target that visits every address it is shown.`);
      if (!byCallback && !text("expect")) throw new ToolError('"expect" is empty. It may be left out only when the proof is the target calling back.');
      const pattern = text("expect") ? checkExpectation(text("expect")) : undefined;
      const waitSec = Math.min(CALLBACK_WAIT_MAX_SEC, Math.max(1, Number(input.callback_wait_sec) || CALLBACK_WAIT_SEC));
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
      // Each run gets an address of its own, so a call can be told apart from the run before and from the control.
      const proofHits: CallbackHit[][] = [];
      let slowest = 0;
      const runWithCallback = async (command: string, waitMs: () => number) => {
        if (!byCallback) return { output: await run(command), hits: [] as CallbackHit[] };
        const { token, url } = opts.callback!.mint();
        const output = await run(command.replaceAll(CALLBACK_MARK, url));
        const started = Date.now();
        const hits = await opts.callback!.waitFor(token, waitMs(), ctx.signal);
        if (hits.length) slowest = Math.max(slowest, Date.now() - started);
        return { output, hits };
      };
      const before = opts.sent?.();
      const proofRuns: string[] = [];
      for (let i = 0; i < 2; i++) {
        const r = await runWithCallback(text("proof_command"), () => waitSec * 1000);
        proofRuns.push(r.output);
        proofHits.push(r.hits);
      }
      const reached = before === undefined ? undefined : opts.sent!() - before;
      // The control is given as long as the slower proof run needed, and then as long again: enough to see a call that was coming.
      const controlRun = await runWithCallback(text("control_command"), () => (proofHits.every((h) => h.length) ? Math.min(waitSec * 1000, Math.max(2000, slowest * 2)) : 0));
      const control = controlRun.output;
      // The calls stay open a moment longer: one that arrives late for the control still counts against it.
      const controlHits = controlRun.hits;
      // Text a command prints by itself is not evidence about the target: the proof has to have gone there.
      const notSent = reached !== undefined && reached < proofRuns.length
        ? { confirmed: false, verdict: reached === 0 ? "the proof command sent nothing to a target, so its output says nothing about the target" : "the proof command reached a target in only one of its two runs" }
        : undefined;
      const byText = pattern ? judge(pattern, proofRuns, control) : undefined;
      const byCall = byCallback ? judgeCallback(proofHits, controlHits, opts.sent !== undefined) : undefined;
      // Where both kinds of proof were asked for, both have to hold.
      const { confirmed, verdict } = notSent ?? (byCall && !byCall.confirmed ? byCall : byText && !byText.confirmed ? byText : (byCall ?? byText)!);
      const calls = proofHits.flat().map((h) => ({ from: h.from, t: h.t, method: h.method, path: h.path }));

      const findings = loadFindings(opts.file);
      const existing = findings.findIndex((f) => f.title.toLowerCase() === text("title").toLowerCase());
      const id = existing >= 0 ? findings[existing]!.id : `F-${findings.reduce((max, f) => Math.max(max, Number(f.id.slice(2)) || 0), 0) + 1}`;
      const finding: Finding = {
        id, title: text("title"), severity, target: text("target"), summary: text("summary"), impact: text("impact"), fix: text("fix"),
        proof: { command: text("proof_command"), expect: text("expect") || (byCallback ? "(the target calls the harness's listener)" : ""), control: text("control_command") },
        status: confirmed ? "confirmed" : "unconfirmed", verdict,
        observed: { proof: keep([proofRuns[1]!, ...proofHits.flat().map((h) => `[callback] ${h.t} ${h.method} ${h.path} from ${h.from}`)].join("\n")), control: keep([control, ...controlHits.map((h) => `[callback] ${h.t} ${h.method} ${h.path} from ${h.from}`)].join("\n")) },
        ...(byCallback ? { callbacks: calls } : {}),
        time: new Date().toISOString(),
      };
      if (existing >= 0) findings[existing] = finding;
      else findings.push(finding);
      saveFindings(opts.file, findings);
      opts.log?.add("finding", { id, title: finding.title, severity, target: finding.target, status: finding.status, verdict, ...(byCallback ? { callbacks: calls.length } : {}) });
      opts.onFinding?.(finding);
      return confirmed
        ? `Confirmed and recorded as ${id}: ${verdict}.`
        : `Recorded as ${id}, NOT confirmed: ${verdict}. It stays a lead until a proof holds. Do not present it as a vulnerability.\n\nProof output:\n${keep(proofRuns[1]!).slice(0, 800)}\n\nControl output:\n${keep(control).slice(0, 800)}`;
    },
  };
}

/** While exploring: an address of the harness's listener to plant in a payload, and whether the target has called it. */
export function callbackTool(listener: CallbackListener, held: boolean): Tool {
  return {
    readOnly: true,
    spec: {
      name: "callback",
      description: `Find out whether a target calls out when you cannot see the effect in its response (blind injection, server-side request forgery, blind cross-site scripting). "new" gives you a fresh address on the harness's own listener to put in a payload. "check" with its token lists the calls that arrived there: when, from which address, and what was sent. ${held ? "Your own commands cannot reach the listener, so a call listed here came from somewhere else. " : ""}A call seen here is a lead. To record the vulnerability, use the finding tool with ${CALLBACK_MARK} in the proof and control commands.`,
      schema: {
        type: "object",
        properties: {
          action: { type: "string", description: '"new" or "check"' },
          token: { type: "string", description: 'For "check": the token that "new" returned' },
          wait_sec: { type: "integer", description: 'For "check": wait up to this many seconds for a first call. 0 unless given, 60 at most' },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    async run(input, ctx) {
      if (input.action === "new") {
        const { token, url } = listener.mint();
        return `Address: ${url}\nToken: ${token}\nPut the address where the target might fetch, resolve or load it, then use "check" with the token.`;
      }
      if (input.action !== "check") throw new ToolError('action must be "new" or "check".');
      const token = String(input.token ?? "").trim();
      if (!token) throw new ToolError('"check" needs the token that "new" returned.');
      const hits = await listener.waitFor(token, Math.min(60, Math.max(0, Number(input.wait_sec) || 0)) * 1000, ctx.signal);
      if (!hits.length) return "No call has arrived at that address.";
      return `${hits.length} call${hits.length === 1 ? "" : "s"} arrived:\n${hits.map((h) => `- ${h.t} ${h.method} ${h.path} from ${h.from}${h.agent ? `, sent by "${h.agent}"` : ""}${h.body ? `\n  body: ${h.body.replace(/\s+/g, " ").slice(0, 200)}` : ""}`).join("\n")}`;
    },
  };
}
