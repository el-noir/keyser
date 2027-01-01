// Everything `keyser run` and the interactive session share: the flags, the settings, the provider, the sandbox, the agent and its trace.
import { readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Agent, type CompactResult } from "@agent-harness/core/loop/agent.ts";
import type { Retry } from "@agent-harness/core/loop/ask.ts";
import { CLAUDE_CODE_EFFORTS, ClaudeCodeAgent, isClaudeCode } from "../providers/claudecode.ts";
import { loadAllowed } from "../config/allowed.ts";
import { tokenFor } from "../providers/auth.ts";
import { effortLevels, loadBuiltinProfiles, parseProfile } from "@agent-harness/core/model/profile.ts";
import { projectOverview } from "@agent-harness/core/loop/overview.ts";
import { buildSystemPrompt, projectInstructions } from "@agent-harness/core/loop/prompt.ts";
import { createProvider } from "@agent-harness/core/providers/index.ts";
import { homeDir, loadProviders, resolveCredentials, resolveModel } from "@agent-harness/core/providers/registry.ts";
import { createSandbox, describeSandbox, holdsNetwork, wrapCommand, type SandboxMode } from "@agent-harness/core/sandbox/sandbox.ts";
import { toolsFor } from "@agent-harness/core/tools/index.ts";
import { findBrowser } from "@agent-harness/browser/cdp.ts";
import { BrowserSession } from "@agent-harness/browser/tool.ts";
import { Guard } from "@agent-harness/tools/guard.ts";
import { JobManager } from "@agent-harness/tools/jobs.ts";
import { LspHub } from "@agent-harness/lsp/client.ts";
import { HELPER_TOOLS, type HelperRunner } from "@agent-harness/tools/task.ts";
import { WORKER_ENV, workerRunner } from "./workers.ts";
import { memoryBlock, type About, type Added, type MemoryFiles } from "@agent-harness/tools/memory.ts";
import { memoryFiles } from "../config/memory.ts";
import { PRIVATE_OFF, guardEgress, hostOf, isLocalUrl } from "./private.ts";
import { PLAIN_WORDS_NOTE, TECHNICAL_WORDS_NOTE, type Words } from "@agent-harness/tui/session/plainwords.ts";
import { McpHub } from "@agent-harness/mcp/hub.ts";
import { loadSkills } from "@agent-harness/tools/skills.ts";
import { loadMcpConfig, lspTrusted, skillDirs, trustLsp } from "../config/mcp.ts";
import type { TodoItem } from "@agent-harness/tools/todo.ts";
import { sessionTools } from "./tools.ts";
import { summarize } from "@agent-harness/core/trace.ts";
import { zeroUsage, type Activity, type Message, type ToolCall, type ToolResult } from "@agent-harness/core/types.ts";
import { CheckpointStore } from "@agent-harness/core/proof/checkpoint.ts";
import { CompletionGate, type GateVerdict } from "@agent-harness/core/proof/gate.ts";
import { loadSettings, type ApprovalMode } from "../config/settings.ts";
import { show } from "../io/show.ts";
import { UsageError } from "../io/usage.ts";
import { newSessionId, readSession, scanSessions, sessionsDir, type OpenedSession, type SessionHead } from "./store.ts";
import { watchSignals } from "../io/leaving.ts";
import { SessionTrace, newTraceDir, workFolder } from "./trace.ts";
import { when } from "@agent-harness/tui/setup/prompt.ts";
import { SnapshotStore } from "@agent-harness/tools/snapshots.ts";
import { buildReceipt, readTrace, saveReceipt, type Receipt } from "../proof/receipt.ts";
import { EvidenceLog } from "@agent-harness/security/evidence.ts";
import { callbackTool, findingTool, loadFindings } from "@agent-harness/security/findings.ts";
import { callbackAddress, startCallbackListener } from "@agent-harness/security/callback.ts";
import { bridgeCommand } from "@agent-harness/security/bridge.ts";
import { startScopeProxy } from "@agent-harness/security/proxy.ts";
import { describeScope, inScope, loadScope, scopePrompt, targetText } from "@agent-harness/security/scope.ts";
import { proxyEnv } from "@agent-harness/core/sandbox/sandbox.ts";
import { setCommandEnv } from "@agent-harness/core/tools/bash.ts";
import { engagementFiles, findingLines } from "../commands/scope.ts";
import { redoStep, rewindPoints, rewindTo, undoStep, type RewindPoint, type WentBack } from "./history.ts";

/** One line for the user when the proof check sends the agent back to work. */
export function gateLine(verdict: GateVerdict): string {
  if (verdict.reason === "check_failed") return "Not done yet: the check failed, so the agent was sent back to fix it.";
  if (verdict.reason === "failed_command") return "Not done yet: its last command failed, so the agent was sent back.";
  if (verdict.reason === "no_failing_test") return "Not done yet: no test has failed before the change and passed after it, so the agent was sent back to prove it.";
  return "Not done yet: it changed files without running anything to prove they work, so the agent was sent back.";
}

/** One line for the user when the earlier conversation was summarised to make room. */
export function compactLine(result: CompactResult): string {
  if (!result.done) return result.error ? `The conversation could not be summarised: ${result.error}` : "There is too little conversation to summarise yet.";
  const size = result.before ? `, which had grown to about ${Math.round(result.before / 1000)}k tokens` : "";
  return `Summarised the conversation so far${size}, to make room. The agent carries on from its own notes.`;
}

/** The warning beside a final reply that was never verified. */
export function unverifiedLine(reason: NonNullable<GateVerdict["reason"]>): string {
  if (reason === "check_failed") return "Unverified: the check still fails. Treat this result as not working until you have looked.";
  if (reason === "failed_command") return "Unverified: the last command the agent ran failed.";
  if (reason === "no_failing_test") return "Unverified: nothing was seen failing before the change and passing after it, so this fix is not proved.";
  return "Unverified: files were changed and nothing was run afterwards to prove they work.";
}

/** Said to the model when an app shows the session, so it does not speak of a terminal the person is not in. */
const APP_NOTE = "The user reads this conversation in the Keyser desktop app, not in a terminal. The app shows your answers as formatted text with your steps above them, and it shows every picture a tool returns, such as a screenshot, so never doubt that the user can see one. Beside the conversation it has panels for the project's files, terminals, changes and a web browser.";

/** What a session needs from whatever does the work: keyser's own agent, or a stand-in that runs another program. */
export type SessionAgent = Pick<Agent, "messages" | "run" | "steer"> & { undo: () => ReturnType<Agent["undo"]>; steerHint?: string; compact?: Agent["compact"]; rewindTo?: Agent["rewindTo"] };

/** What the session shows and asks. The plain printer is the default; the terminal interface replaces these. */
export interface SessionUi {
  onText: (delta: string) => void;
  onToolCall: (name: string, input: Record<string, unknown>) => void;
  onToolResult: (result: ToolResult) => void;
  /** What the model is doing while there is nothing to show yet: waiting, reasoning, or writing a step. */
  onActivity?: (activity: Activity) => void;
  /** Called when the proof check starts looking, and again with what it found. */
  onGate?: (verdict: GateVerdict | "checking") => void;
  /** Called when the earlier conversation is being summarised to make room, and again with how that went. */
  onCompact?: (result: CompactResult | "working") => void;
  /** An answer was lost on the way and is asked for again. What was shown of it, `takeBack` characters, no longer counts. */
  onRetry?: (retry: Retry) => void;
  /** Something the user should know while the agent works, such as a task nearing its budget. One line. */
  onNotice?: (text: string) => void;
  /** Asked before a call that changes something. Absent means every call runs. */
  approve?: (call: ToolCall) => Promise<true | string>;
  /** Puts the agent's question to the user. Resolves with the answer, or undefined when they close it. */
  ask?: (question: string, options: string[]) => Promise<string | undefined>;
  /** Called with the agent's task list each time it changes. */
  onTodos?: (items: TodoItem[]) => void;
}

export interface Session {
  /** The id this conversation is saved under. */
  id: string;
  /** The agent in use. `start` replaces it. */
  agent: SessionAgent;
  /** Set when another program does the work under its own rules, in words for the status line. keyser's sandbox, questions, undo and proof check do not apply then. */
  ownRules: string | undefined;
  /** The model in use, as <provider>/<model>. */
  model: string;
  cwd: string;
  traceDir: string;
  quiet: boolean;
  /** --plain was given: use the line-by-line session even in a terminal. */
  plain: boolean;
  /** The task given with --prompt-file, --prompt or as plain words, if any. */
  task: string | undefined;
  /** The saved session being continued, when -c, -r or --session was given. */
  resumed: OpenedSession | undefined;
  /** One line on how commands are confined, for the session header. */
  sandboxNote: string;
  /** True when commands really run inside a sandbox, so they need no question in auto-edit mode. */
  commandsSandboxed: boolean;
  /** The command that must pass before the agent may call its work done, when one is set. */
  check: string | undefined;
  /** Whether the finish check runs in this session. */
  gateOn: boolean;
  approvals: ApprovalMode;
  /** The effort level in force, or undefined when the model takes none. */
  effort: string | undefined;
  /** The levels the current model accepts, lowest first, and the one used when none is chosen. Empty for a model with no such setting. */
  efforts: { levels: string[]; default: string | undefined };
  /** Set by `start` when the level asked for could not be used with the new model, in words for the user. */
  effortNote: string | undefined;
  /** True once a web search or a web page has entered the conversation. Text from the web can carry instructions, so the interface is more careful with commands after it. */
  webSeen: boolean;
  /** The agent's browser, where it has one. A program that shows the session can lend it a page the person sees. */
  browser: BrowserSession | undefined;
  /** True when the app that shows the session said it has a Browser panel for that browser to work in. */
  browserPanel: boolean;
  /** One line per MCP server, starting them if they have not started yet. Empty when none is set up. */
  mcpStatus: () => Promise<string[]>;
  /** The skills the agent can load, as "name: description". */
  skillList: string[];
  ui: SessionUi;
  /** Writes progress to stderr unless --quiet was given. */
  err: (text: string) => void;
  /** Ends a streamed line that has no newline yet. */
  endLine: () => void;
  /** The security engagement this session is held to, when the folder has one. */
  scope: { name: string; locked: boolean; lines: () => string[]; findings: () => string[] } | undefined;
  /** What one task may cost, and whether this model has a known price to hold it to. */
  budget: () => { usd: number | undefined; priced: boolean };
  /** Sets or lifts the limit for the tasks that follow in this session. */
  setBudget: (usd: number | undefined) => void;
  /** True in private mode where nothing keeps commands off the network, so every command waits for the user. */
  privateUnheld: boolean;
  /** Set in private mode: where requests went, and what was refused. */
  private: { summary: () => string; lines: () => string[] } | undefined;
  /** The two files of notes kept between sessions. Undefined where memory is off. */
  memory: MemoryFiles | undefined;
  /** Who the agent writes for: "plain" is everyday words for people who do not write code. */
  words: Words;
  /** Changes who the agent writes for. The agent in use is told at its next message; a later one starts that way. */
  setWords: (words: Words) => void;
  /** Turns test-first proof on or off for the runs that follow. A no-op where another program does the work. */
  failFirst: (on: boolean) => void;
  /** The proof receipt of the run that just ended: what changed and what shows it works. Undefined when nothing changed. */
  receipt: () => Receipt | undefined;
  /** Undoes the agent's last step that changed the folder, commands included. Undefined when there is nothing to undo. */
  undo: () => WentBack | undefined;
  /** Brings back what the last undo or rewind took away. */
  redo: () => WentBack | undefined;
  /** The earlier messages the folder and conversation can return to, newest first. Empty where snapshots are not available. */
  rewindPoints: () => RewindPoint[];
  /** Returns to the moment a message was sent. `text` is that message, to edit and send again. */
  rewind: (id: number) => WentBack & { conversation: boolean; empty: boolean; text: string };
  /** Says why whole-folder undo is not available here, when it is not. */
  snapshotNote: () => string | undefined;
  /** Keeps the undo history when the conversation moves to a new id. */
  moveHistory: (from: string, to: string) => void;
  /** Puts the project's AGENTS.md or CLAUDE.md in front of the first message. */
  withInstructions: (task: string) => string;
  /**
   * Replaces the agent: a new conversation, another model, or a saved one. With `checkpointsFor`, file changes can be
   * undone, and the saved originals are kept beside that session. Throws, and keeps the current agent, when the model cannot be used.
   */
  start: (opts: { model?: string; messages?: Message[]; checkpointsFor?: string; effort?: string | null }) => Promise<void>;
}

/** Parses the flags, builds the agent, and hands it to `use`. A failure anywhere still leaves an error summary in the trace directory. */
export async function withSession(args: string[], use: (session: Session) => Promise<number>, pick?: (sessions: SessionHead[]) => Promise<SessionHead | undefined>, opts: { checkpoints?: boolean; interactive?: boolean; memory?: boolean; /** Another program shows the session and puts its questions to a person, so no terminal is needed for either. */ served?: boolean } = {}): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      continue: { type: "boolean", short: "c", default: false },
      resume: { type: "boolean", short: "r", default: false },
      session: { type: "string" },
      plain: { type: "boolean", default: false },
      approvals: { type: "string" },
      model: { type: "string" },
      effort: { type: "string" },
      words: { type: "string" },
      "prompt-file": { type: "string" },
      prompt: { type: "string", short: "p" },
      "trace-dir": { type: "string" },
      "max-turns": { type: "string" },
      "max-cost": { type: "string" },
      budget: { type: "string" },
      cwd: { type: "string" },
      profile: { type: "string" },
      "base-url": { type: "string" },
      sandbox: { type: "string" },
      "allow-net": { type: "boolean", default: false },
      "allow-write": { type: "string", multiple: true },
      quiet: { type: "boolean", default: false },
      check: { type: "string" },
      gate: { type: "boolean", default: false },
      "fail-first": { type: "boolean", default: false },
      "no-gate": { type: "boolean", default: false },
      "no-web": { type: "boolean", default: false },
      "no-memory": { type: "boolean", default: false },
      private: { type: "boolean", default: false },
      "no-scope": { type: "boolean", default: false },
      "browser-panel": { type: "boolean", default: false },
    },
  });
  const cwd = resolve(values.cwd ?? process.cwd());
  if (values["prompt-file"] !== undefined && !statSync(values["prompt-file"], { throwIfNoEntry: false })?.isFile()) throw new UsageError(`--prompt-file ${values["prompt-file"]} is not a file.`);
  if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new UsageError(`--cwd ${values.cwd} is not a folder.`);
  const settings = loadSettings(cwd);
  for (const warning of settings.warnings) process.stderr.write(`keyser: ${warning}\n`);

  let resumed: OpenedSession | undefined;
  if (values.continue || values.resume || values.session) {
    const { sessions: saved, damaged } = scanSessions(cwd);
    if (!opts.served) for (const path of damaged) process.stderr.write(`keyser: a saved conversation cannot be read, because its file is damaged: ${path}\n`);
    const chosen = values.session ? saved.find((s) => s.id.startsWith(values.session!)) : values.continue ? saved[0] : await pick?.(saved);
    resumed = chosen && readSession(cwd, chosen.id);
    if (chosen && !resumed) throw new UsageError(`"${chosen.title}" cannot be opened: its file is damaged, and there is no earlier copy of it.`);
    if (resumed?.copyFrom) process.stderr.write(`keyser: the file of this conversation was damaged, so the copy saved before it is used. What was said after ${when(resumed.copyFrom)} is missing.\n`);
    if (resumed?.working?.live) process.stderr.write("keyser: another window is working on this conversation right now. What you do here is kept as a copy of its own.\n");
    if (!resumed) throw new UsageError(values.session ? `No saved session here starts with "${values.session}".` : saved.length ? "No session was picked." : `No saved sessions for ${cwd}.`);
  }

  // A resumed session keeps its model unless another is asked for: the saved turns were written for that model's provider.
  const firstModel = values.model ?? resumed?.model ?? settings.values.model;
  if (!firstModel) throw new UsageError("No model is chosen yet. Run `keyser setup` to pick one, or pass --model <provider>/<model>.");
  const sandboxMode = values.sandbox ?? settings.values.sandbox ?? "auto";
  if (!["auto", "on", "off"].includes(sandboxMode)) throw new UsageError("--sandbox must be auto, on or off.");
  const approvals = (values.approvals ?? settings.values.approvals ?? "auto-edit") as ApprovalMode;
  if (!["ask", "auto-edit", "full-auto"].includes(approvals)) throw new UsageError("--approvals must be ask, auto-edit or full-auto.");
  // The proof check is on unless it is turned off: a check command when one is set, otherwise the built-in rule.
  const check = values.check ?? settings.values.check;
  if (values.words !== undefined && values.words !== "plain" && values.words !== "technical") throw new UsageError("--words must be plain or technical.");
  let words: Words = (values.words as Words | undefined) ?? settings.values.words ?? "technical";
  const gateOn = !values["no-gate"] && (Boolean(values.check) || values.gate || settings.values.gate !== "off");
  // Private mode: the model runs on this machine, nothing else is reachable, and every request is checked and counted.
  // A conversation held in private stays so when it is carried on from a command line, where one forgotten flag would
  // send all of it out. In the app the person sees the setting.
  const wasPrivate = Boolean(resumed?.private) && !opts.served;
  const privateOn = values.private || settings.values.private === "on" || wasPrivate;
  if (wasPrivate && !values.private && settings.values.private !== "on") process.stderr.write("keyser: this conversation was held in private mode, so it is carried on in private mode. Start a new one to work without it.\n");
  if (privateOn && values["allow-net"]) throw new UsageError("--private keeps commands off the network, and --allow-net lets them on it. Use one or the other.");
  const egress = privateOn ? guardEgress() : undefined;
  const web = !privateOn && !values["no-web"] && settings.values.web !== "off";
  // Only where the caller asks for it: `keyser run` is measured, and each run there must stand on its own.
  const memory = opts.memory && !values["no-memory"] && settings.values.memory !== "off" && !process.env[WORKER_ENV] ? memoryFiles(cwd) : undefined;
  // The model gets a way to ask the user only where the full interface will be there to show the question.
  const canAsk = Boolean(opts.served) || Boolean(opts.interactive) && !values.plain && !values.quiet && Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY);
  const numberFlag = (name: "max-turns" | "max-cost" | "budget") => {
    if (values[name] === undefined) return undefined;
    const n = Number(values[name]);
    if (!Number.isFinite(n) || n <= 0) throw new UsageError(`--${name} must be a positive number.`);
    return n;
  };
  // How many model calls one message may take. A person at the keyboard can stop it, so there the default is no
  // limit; a run nobody is watching stops at 1000. The flag wins over the saved setting; "off" means no limit.
  const watched = Boolean(opts.served) || Boolean(opts.interactive) && Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY);
  const turnsWord = values["max-turns"] ?? settings.values.turns;
  if (values["max-turns"] !== undefined && values["max-turns"] !== "off") numberFlag("max-turns");
  const maxTurns = turnsWord === "off" ? Infinity : turnsWord !== undefined ? Number(turnsWord) : watched ? Infinity : 1000;
  // How long the agent keeps trying when the provider cannot be reached. Someone who can stop it may come back to it
  // hours later; a run that nobody watches ends, so that whatever started it can decide.
  const patienceSeconds = watched ? 6 * 3600 : 15 * 60;
  const maxCostUsd = numberFlag("max-cost");
  // What one task may cost. The flag wins over the saved setting.
  let budget = numberFlag("budget") ?? (settings.values.budget ? Number(settings.values.budget) : undefined);
  const money = (usd: number) => `$${usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2)}`;
  const firstTraceDir = resolve(values["trace-dir"] ?? newTraceDir());

  // Background jobs belong to this process: they are stopped when it ends, however it ends.
  const guard = new Guard();
  const jobs = new JobManager(join(firstTraceDir, "jobs"), undefined, guard);
  process.on("exit", () => jobs.stopAll());
  // MCP servers and skills are fixed for the session, so the tool definitions that name them never change.
  const mcpConfig = loadMcpConfig(cwd);
  for (const note of mcpConfig.notes) process.stderr.write(`keyser: ${note}\n`);
  // An MCP server is another program, or another machine, that keyser cannot keep off the network.
  if (privateOn && Object.keys(mcpConfig.servers).length) process.stderr.write("keyser: private mode: the MCP servers are not started in this session.\n");
  const mcp = !privateOn && Object.keys(mcpConfig.servers).length ? new McpHub(mcpConfig.servers) : undefined;
  if (mcp) process.on("exit", () => mcp.close());
  const skills = loadSkills(skillDirs(cwd));
  // A security engagement set for this folder holds the whole session to its targets: commands and the browser
  // reach the network only through a proxy that lets nothing else out, and what they send is written down.
  const engagementAt = engagementFiles(cwd);
  const saved = values["no-scope"] ? undefined : loadScope(engagementAt.scope);
  const engagement = saved?.active ? saved : undefined;
  if (privateOn && engagement) throw new UsageError(`A security engagement ("${engagement.name}") is in force in this folder, and its targets are on the network, so private mode cannot be on as well. End the engagement, or pass --no-scope.`);
  const evidence = engagement ? new EvidenceLog(engagementAt.evidence) : undefined;
  // For proof by callback: a listener of the harness's own that the targets can call. Commands held by the lock cannot reach it.
  const callbackAt = engagement ? callbackAddress(engagement) : undefined;
  const callbacks = callbackAt ? await startCallbackListener(callbackAt, evidence) : undefined;
  if (callbacks) process.on("exit", () => callbacks.close());
  const scopeProxy = engagement ? await startScopeProxy(() => engagement, evidence, (host, port) => (callbacks?.isSelf(host, port) ? "that is the harness's own callback listener, which only a target may call" : undefined)) : undefined;
  if (scopeProxy) process.on("exit", () => scopeProxy.close());
  let scopeLocked = false;
  // The browser is started only when the agent first uses it. Without one installed the tool is not offered.
  // A browser makes requests of its own in the background, which nothing here could hold, so private mode has none.
  // An app with a Browser panel lends the agent a page there, which the person watches. An engagement keeps its own
  // browser, because only that one is held to the targets.
  const panel = Boolean(opts.served) && values["browser-panel"] && !privateOn && !scopeProxy;
  const browser = !privateOn && (panel || findBrowser()) ? new BrowserSession(scopeProxy ? { proxy: `http://127.0.0.1:${scopeProxy.port}` } : {}) : undefined;
  if (browser) process.on("exit", () => browser.kill());
  // Language servers, started the first time a file of their language is edited or asked about.
  let lsp: LspHub | undefined;
  process.on("exit", () => lsp?.close());
  const LSP_ALWAYS = "Yes, for this project from now on";
  const LSP_ONCE = "Yes, for this session only";
  /** Where no sandbox holds the server, the user decides once per project; where nobody can be asked, it stays off. */
  const allowLsp = async (language: string): Promise<boolean> => {
    if (settings.values.lsp === "on" || lspTrusted(cwd)) return true;
    if (!canAsk || !ui.ask) return false;
    const answer = await ui.ask(`Start the ${language} language server for this project? It reports type errors right after each edit. It loads code from this project, as an editor does, and no sandbox holds it on this system.`, [LSP_ALWAYS, LSP_ONCE, "No"]);
    if (answer === LSP_ALWAYS) trustLsp(cwd);
    return answer === LSP_ALWAYS || answer === LSP_ONCE;
  };
  let helpers = 0;

  const abort = new AbortController();
  watchSignals(() => abort.abort(new Error("interrupted")));

  const quiet = values.quiet;
  const err = (s: string) => { if (!quiet) show(process.stderr, s); };
  // Where the conversation is saved as well, that is what the person is told about: it fails for the same reason.
  const noRecord = (why: string) => { if (!opts.interactive) process.stderr.write(`keyser: the record of this run is not complete, because it could not be written: ${why}\n`); };
  let midLine = false;
  const ui: SessionUi = {
    onText: (delta) => { err(delta); midLine = !delta.endsWith("\n"); },
    onToolCall: (name, input) => {
      const brief = JSON.stringify(input);
      err(`${midLine ? "\n" : ""}> ${name} ${brief.length > 160 ? brief.slice(0, 160) + "…" : brief}\n`);
      midLine = false;
    },
    onToolResult: (r) => { if (r.isError) err(`  ! ${r.output.split("\n")[0]?.slice(0, 160)}\n`); },
    onCompact: (result) => {
      if (result === "working") return;
      err(`${midLine ? "\n" : ""}  ~ ${compactLine(result)}\n`);
      midLine = false;
    },
    onNotice: (text) => {
      err(`${midLine ? "\n" : ""}  ! ${text}\n`);
      midLine = false;
    },
    onRetry: (retry) => {
      // What is printed stays printed, so an answer cut short is named as such. A long wait does not fill the screen.
      if (!retry.takeBack && retry.attempt > 6 && retry.attempt % 10) return;
      err(`${midLine ? "\n" : ""}  ~ ${retry.line}${retry.takeBack ? " The unfinished answer above is dropped and starts again." : ""}\n`);
      midLine = false;
    },
    onGate: (verdict) => {
      // Only a line that was written ends the reply's last line; a silent step must leave it open for the next writer.
      const line = verdict === "checking" ? (check ? `> check: ${check}` : "") : verdict.pass ? "" : `  ! ${gateLine(verdict)}`;
      if (!line) return;
      err(`${midLine ? "\n" : ""}${line}\n`);
      midLine = false;
    },
  };

  // The level the user asked for, by flag or setting. A flag is passed on as given, so a level newer than keyser's own
  // list can still be used; a setting the model does not accept is dropped with a note.
  let wanted: { level: string; forced: boolean } | undefined = values.effort ? { level: values.effort, forced: true } : settings.values.effort ? { level: settings.values.effort, forced: false } : undefined;
  let effortNote: string | undefined;
  /** The level the user chose, where this model takes it. Undefined leaves the model on its own default. */
  const pickEffort = (model: string, efforts: { levels: string[]; default: string | undefined }): string | undefined => {
    effortNote = undefined;
    if (!wanted) return undefined;
    if (efforts.levels.includes(wanted.level) || wanted.forced) return wanted.level;
    effortNote = efforts.levels.length ? `${model} does not take effort "${wanted.level}" (it takes ${efforts.levels.join(", ")}). Using its default${efforts.default ? `, ${efforts.default}` : ""}.` : `${model} has no effort setting, so "${wanted.level}" is not sent.`;
    return undefined;
  };
  let live: Session | undefined;
  // One gate object per agent, always there, so test-first proof can be switched on for a single run.
  let gate: CompletionGate | undefined;
  let failFirst = values["fail-first"] && !values["no-gate"];
  let priced = false;
  // Folder snapshots, one store per conversation. A model change keeps the store, so the undo history survives it.
  const stores = new Map<string, SnapshotStore | undefined>();
  let store: SnapshotStore | undefined;
  /** What the user typed, by the text that was sent for it, which may carry the project's instructions in front. */
  const typed = new Map<string, string>();
  /** The whole message behind each point one can go back to. A point only keeps its first line. */
  const sentAt = new WeakMap<object, string>();
  const storeFor = (key: string | undefined) => {
    if (!key) return undefined;
    if (!stores.has(key)) stores.set(key, SnapshotStore.open(workFolder("snapshots", basename(sessionsDir(cwd)), key), cwd, key === resumed?.id && resumed.working?.live));
    return stores.get(key);
  };
  /** Builds an agent for one model. A failure is the harness's own, and the trace directory must still say so. */
  const build = async (model: string, traceDir: string, checkpointsFor?: string) => {
    const trace = new SessionTrace(traceDir, noRecord);
    const startedAt = Date.now();
    if (isClaudeCode(model)) {
      // The user's installed Claude Code does the work, signed in by the user in that program. Nothing of keyser's engine runs.
      const efforts = { levels: CLAUDE_CODE_EFFORTS, default: undefined };
      const effort = pickEffort(model, efforts);
      const agent: SessionAgent = new ClaudeCodeAgent({
        model,
        ...(effort ? { effort } : {}),
        cwd,
        trace,
        ...(checkpointsFor ? { sessionKey: checkpointsFor } : {}),
        mode: () => live?.approvals ?? approvals,
        allowed: loadAllowed,
        signal: abort.signal,
        onText: (delta) => ui.onText(delta),
        onToolCall: (name, input) => ui.onToolCall(name, input),
        onToolResult: (r) => ui.onToolResult(r),
        onDenied: (tool) => ui.onToolResult({ id: "", name: tool, output: "Claude Code did not allow this. Its own permission rules apply: allow it in Claude Code's settings, or choose a looser mode with /permissions.", isError: true }),
      });
      gate = undefined;
      store = undefined;
      return { agent, sandbox: createSandbox({ mode: "off", cwd, allowNet: true, extraWritable: [] }), ownRules: "Claude Code's own rules", effort, efforts };
    }
    try {
      const override = values.profile ? parseProfile(readFileSync(values.profile, "utf8"), values.profile) : undefined;
      const target = resolveModel(model, loadBuiltinProfiles(), loadProviders(), override);
      // The profile describes the family; which levels this model takes is looked up by its own name.
      const efforts = effortLevels(target.profile, (target.model.split("/").pop() ?? target.model).split(":")[0] ?? target.model);
      const effort = pickEffort(model, efforts);
      // Only a level the user chose is put in. Otherwise the request goes out as the profile has it.
      if (effort) target.profile = { ...target.profile, effort };
      const creds = resolveCredentials(target.provider, target.entry, process.env, values["base-url"]);
      // The Anthropic SDK has its own credential sources beyond the key, and a custom address may need no key at all.
      if (creds.source === "missing" && target.entry.wire !== "anthropic" && !values["base-url"] && !(target.entry.baseUrlEnv && process.env[target.entry.baseUrlEnv])) {
        throw new Error(`${target.entry.keyEnv} is not set. Set it, or run: keyser login ${target.provider}`);
      }
      const modelAt = creds.baseUrl ?? target.entry.baseUrl;
      if (privateOn && !isLocalUrl(modelAt)) throw new Error(`Private mode needs a model that runs on this machine, and ${model} is at ${hostOf(modelAt) ?? "its provider's own address"}. Use a local one, such as ollama/<model> or lmstudio/<model>, or leave private mode off.`);
      // Fails now, before any work, if the account is not signed in.
      const token = tokenFor(creds);
      if (token) await token();
      const provider = createProvider(target.model, target.profile, {
        baseUrl: creds.baseUrl,
        apiKey: creds.apiKey,
        ...(token ? { token } : {}),
      });
      const sandbox = createSandbox({
        mode: sandboxMode as SandboxMode,
        cwd,
        allowNet: values["allow-net"],
        extraWritable: [traceDir, ...(values["allow-write"] ?? []).map((d) => resolve(d))],
      });
      // "Confined" means writes and the network are both held. On Windows only writes are, so asking and the scope lock stay as they are without a sandbox.
      const confined = holdsNetwork(sandbox);
      // Where nothing holds commands off the network, each one has to wait for a person. Without one, the promise cannot be kept.
      if (privateOn && !confined && !canAsk) throw new Error(`Private mode cannot be kept here with nobody watching: ${sandbox.enabled ? "this system has no sandbox that keeps commands off the network" : "the sandbox is off"}, so a command could send anything anywhere. Open the full session (keyser --private), where each command waits for your yes${sandbox.enabled ? "" : ", or leave --sandbox off out"}.`);
      if (scopeProxy) {
        scopeLocked = confined;
        // Inside a sandbox the proxy is the only way out. Without one, commands are only pointed at it, which a
        // program can ignore, so the session says plainly that the lock is not in force for commands.
        if (confined) sandbox.via = { socket: scopeProxy.socket ?? "", port: scopeProxy.port, helper: bridgeCommand(scopeProxy.socket ?? "", scopeProxy.port) };
        else setCommandEnv(proxyEnv(scopeProxy.port));
      }
      // Where nothing holds the server and nobody can be asked, it is used only if the user already said yes.
      const lspUsable = privateOn ? confined : confined || settings.values.lsp === "on" || canAsk || lspTrusted(cwd);
      if (settings.values.lsp !== "off" && lspUsable && target.profile.tools.includes("lsp")) {
        const quote = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`;
        lsp ??= new LspHub(cwd, confined ? { wrap: (argv) => wrapCommand(sandbox, argv.map(quote).join(" ")) } : { allow: allowLsp });
      }
      const system = buildSystemPrompt(target.profile, cwd, describeSandbox(sandbox), undefined, opts.served ? "in the Keyser desktop app" : "") + (opts.served ? `\n\n${APP_NOTE}` : "") + (engagement ? `\n\n${scopePrompt(engagement, confined, Boolean(callbacks))}` : "") + (words === "plain" ? `\n\n${PLAIN_WORDS_NOTE}` : "");
      const shared = {
        web, target, creds, jobs, skills,
        ...(lsp ? { lsp } : {}),
        onWeb: () => { if (live) live.webSeen = true; },
      };
      // A helper is the same model with an empty conversation and only the tools that look. What it spends is
      // charged to the agent it works for.
      const helper: HelperRunner = async (prompt, signal) => {
        const helperTools = toolsFor({ ...target.profile, tools: target.profile.tools.filter((name) => HELPER_TOOLS.includes(name)) }, sessionTools(shared));
        const helperDir = join(traceDir, "helpers", String(++helpers));
        const worker = new Agent({
          provider, profile: target.profile, model, system, tools: helperTools, cwd,
          spillDir: join(helperDir, "outputs"),
          sandbox: sandbox.enabled ? sandbox : undefined,
          trace: new SessionTrace(helperDir, noRecord),
          maxTurns: 40,
          patienceSeconds,
          signal: abort.signal,
          // Nothing a helper writes is shown, so there is nothing to take back.
          onRetry: (retry) => ui.onRetry?.({ ...retry, takeBack: 0 }),
          approve: (call) => ui.approve?.(call) ?? Promise.resolve(true),
        });
        const result = await worker.run(prompt, signal);
        const s = result.summary;
        agent.charge({ input: s.input_tokens - s.cache_read_tokens - s.cache_write_tokens, output: s.output_tokens, cacheRead: s.cache_read_tokens, cacheWrite: s.cache_write_tokens });
        return { text: result.text, status: result.status, turns: s.turns, ...(result.error ? { error: result.error } : {}) };
      };
      // Workers do real work in copies of the folder. A worker gets none of its own, and a security engagement's
      // lock belongs to the folder itself, so there are none while one is in force.
      const workers = process.env[WORKER_ENV] || engagement ? undefined : workerRunner({
        cwd,
        dir: join(traceDir, "workers"),
        flags: () => [
          "--model", model, "--max-turns", "80", "--sandbox", sandboxMode,
          // A worker cannot ask. Its edits stay in its copy until they are brought back, which the user's yes to the call covers.
          "--approvals", (live?.approvals ?? approvals) === "full-auto" ? "full-auto" : "auto-edit",
          ...(effort ? ["--effort", effort] : []), ...(values.profile ? ["--profile", resolve(values.profile)] : []), ...(values["base-url"] ? ["--base-url", values["base-url"]] : []),
          ...(values["allow-net"] ? ["--allow-net"] : []), ...(web ? [] : ["--no-web"]), ...(privateOn ? ["--private"] : []),
        ],
        charge: (usage) => agent.charge(usage),
        onProgress: (line) => ui.onNotice?.(line),
      });
      const snapshots = storeFor(checkpointsFor);
      const agentGate = new CompletionGate({ ...(gateOn && check ? { check } : {}), rule: gateOn && !check, failFirst });
      const agent: Agent = new Agent({
        provider,
        profile: target.profile,
        model,
        system,
        tools: [
          ...toolsFor(target.profile, sessionTools({
            ...shared, helper,
            ...(workers ? { workers } : {}),
            ...(memory ? { memory: {
              files: memory,
              // The full session asks the user instead (see needsApproval). Where nobody is asked, it is refused.
              refuse: () => (live?.webSeen && !canAsk ? "Not saved: this conversation has read from the web or an outside tool, and a note written after that could carry its instructions into later sessions. Tell the user what you wanted to remember; they can save it with /remember." : undefined),
              onSaved: (about: About, added: Added) => ui.onNotice?.(`Remembered about ${about === "user" ? "you" : "this project"}: ${added.note.replace(/^\d{4}-\d{2}-\d{2}: /, "")}`),
            } } : {}),
            ...(mcp ? { mcp } : {}),
            ...(browser ? { browser, panel } : {}),
            onTodos: (items) => ui.onTodos?.(items),
            ...(canAsk ? { ask: (question: string, options: string[]) => ui.ask?.(question, options) ?? Promise.resolve(undefined) } : {}),
          })),
          ...(engagement ? [findingTool({ file: engagementAt.findings, scope: () => engagement, ...(evidence ? { log: evidence } : {}), ...(confined ? { sent: () => scopeProxy!.counts().allowed } : {}), ...(callbacks ? { callback: callbacks } : {}) }), ...(callbacks ? [callbackTool(callbacks, confined)] : [])] : []),
        ],
        cwd,
        spillDir: join(traceDir, "outputs"),
        sandbox: sandbox.enabled ? sandbox : undefined,
        trace,
        maxTurns,
        maxCostUsd,
        patienceSeconds,
        signal: abort.signal,
        // Whole-folder snapshots where git is installed; otherwise the file tools' own checkpoints.
        ...(snapshots
          ? {
              onStep: async (step: { kind: "run" | "tools"; messages: number; label: string }) => {
                const text = typed.get(step.label) ?? step.label;
                const began = Date.now();
                const taken = await snapshots.takeLater({ kind: step.kind, label: text, ...(step.kind === "run" ? { messages: step.messages } : {}) });
                // In the trace, so a slow session shows whether recording the folder was part of it.
                trace.event("record", { kind: step.kind, ms: Date.now() - began, ...(taken ? { point: taken.id } : { failed: true }) });
                if (taken && step.kind === "run") sentAt.set(taken, text);
              },
            }
          : checkpointsFor ? { checkpoints: new CheckpointStore(workFolder("checkpoints", basename(sessionsDir(cwd)), checkpointsFor)) } : {}),
        // The hooks are looked up on each call, so an interface can take them over after the agent exists.
        onText: (delta) => ui.onText(delta),
        onActivity: (activity) => ui.onActivity?.(activity),
        onRetry: (retry) => ui.onRetry?.(retry),
        onToolCall: (name, input) => {
          // In an engagement, everything the agent does is on the record, not only what reached the network.
          if (!["read", "search", "todo", "ask", "lsp"].includes(name)) evidence?.add("action", { tool: name, input });
          if (name === "bash") guard.commandBegan();
          ui.onToolCall(name, input);
        },
        onToolResult: (r) => {
          if (r.name === "bash") guard.commandEnded();
          ui.onToolResult(r);
        },
        approve: (call) => ui.approve?.(call) ?? Promise.resolve(true),
        onCompact: (result) => {
          // The messages a point counted are gone after a summary; its files can still be restored.
          if (result !== "working" && result.done) snapshots?.forgetConversation();
          ui.onCompact?.(result);
        },
        gate: agentGate,
        onGate: (verdict: GateVerdict | "checking") => ui.onGate?.(verdict),
        onBudget: ({ kind, spentUsd, budgetUsd }) =>
          ui.onNotice?.(kind === "warning"
            ? `This task has used ${money(spentUsd)} of its ${money(budgetUsd)} budget. The agent was told to wrap up.`
            : `Stopped at the budget: this task used ${money(spentUsd)} of ${money(budgetUsd)}. The files are as the agent left them. Send "continue" to give it the same again.`),
      });
      agent.budgetUsd = budget;
      priced = Boolean(target.profile.price);
      gate = agentGate;
      store = snapshots;
      return { agent: agent as SessionAgent, sandbox, ownRules: undefined as string | undefined, effort: effort ?? efforts.default, efforts };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      trace.event("end", { status: "error", error: message });
      trace.summary(summarize(model, "error", 0, zeroUsage(), undefined, Date.now() - startedAt, message));
      throw e;
    }
  };

  const id = resumed?.id ?? newSessionId();
  const first = await build(firstModel, firstTraceDir, opts.checkpoints ? id : undefined);
  const sandbox = first.sandbox;
  // The full interface shows this in its status line instead.
  if (!first.ownRules && sandbox.enabled && sandbox.backend === "none" && (values.plain || !process.stdin.isTTY || !process.stdout.isTTY)) err(`keyser: no command sandbox works here${sandbox.why ? `: ${sandbox.why}` : " (bubblewrap on Linux, sandbox-exec on macOS)"}. File writes are still limited to the working directory; commands are not.\n`);
  if (resumed) first.agent.messages.push(...resumed.messages);
  if (engagement) {
    evidence?.add("start", { engagement: engagement.name, targets: engagement.targets.map(targetText), model: firstModel, locked: scopeLocked });
    const open = inScope(engagement, engagement.targets[0]!.host, engagement.targets[0]!.port ?? 443);
    if (!open.ok) err(`keyser: ${open.why}, so no target can be reached now. See: keyser scope\n`);
    if (first.ownRules) err("keyser: the security engagement is NOT in force: another program does the work under its own rules.\n");
    else if (!scopeLocked) err(`keyser: commands are not sandboxed in this session, so they are only pointed at the scope proxy and a program can ignore it. The browser is held to the targets. With the sandbox on, on Linux with bubblewrap or on macOS, commands are locked too.\n`);
  }
  if (effortNote) err(`keyser: ${effortNote}\n`);
  // A limit that cannot be kept is said out loud, so nobody relies on it.
  if (budget !== undefined && !(priced && !first.ownRules)) err(`keyser: the budget of ${money(budget)} a task cannot be kept here: the price of ${firstModel} is not known. Use --max-turns to limit the work instead.\n`);

  const session: Session = {
    id,
    agent: first.agent,
    ownRules: first.ownRules,
    model: firstModel,
    cwd,
    traceDir: firstTraceDir,
    quiet,
    plain: values.plain,
    task: values["prompt-file"] ? readFileSync(values["prompt-file"], "utf8") : (values.prompt ?? (positionals.length ? positionals.join(" ") : undefined)),
    resumed,
    sandboxNote: (privateOn ? "private · " : "") + (!sandbox.enabled ? "sandbox off" : sandbox.backend === "none" ? "file writes limited to this folder, commands not sandboxed" : sandbox.backend === "restricted" ? "commands can write only in this folder; the network is not blocked" : `sandbox on${sandbox.via ? ", network locked to the engagement's targets" : sandbox.allowNet ? ", network allowed" : ", no network"}`) + (engagement && !sandbox.via ? `, engagement "${engagement.name}" not locked for commands` : ""),
    scope: engagement && !first.ownRules ? {
      name: engagement.name,
      locked: scopeLocked,
      lines: () => {
        const counts = scopeProxy!.counts();
        return [...describeScope(engagement), ...(callbacks ? [`listener     ${callbacks.base}, for proof by callback${engagement.callback ? "" : " (targets on this machine only)"}`] : []), `lock         ${scopeLocked ? "on: commands and the browser can reach only the targets" : "browser only: commands are not sandboxed here, so they are pointed at the proxy but not held to it"}`, `this session ${counts.allowed} requests let through, ${counts.blocked} refused`, `evidence     ${engagementAt.evidence}`];
      },
      findings: () => findingLines(loadFindings(engagementAt.findings)),
    } : undefined,
    commandsSandboxed: holdsNetwork(sandbox),
    check: gateOn ? check : undefined,
    gateOn,
    approvals,
    effort: first.effort,
    efforts: first.efforts,
    effortNote: undefined,
    webSeen: false,
    browser,
    browserPanel: Boolean(panel),
    mcpStatus: async () => [...(mcp ? await mcp.status() : []), ...mcpConfig.notes],
    skillList: skills.map((s) => `${s.name}: ${s.description}`),
    ui,
    err,
    endLine: () => {
      if (midLine) err("\n");
      midLine = false;
    },
    budget: () => ({ usd: budget, priced: priced && !session.ownRules }),
    setBudget: (usd) => {
      budget = usd;
      if ("budgetUsd" in session.agent) (session.agent as unknown as Agent).budgetUsd = usd;
    },
    privateUnheld: Boolean(egress) && !holdsNetwork(sandbox),
    private: egress && {
      summary: egress.summary,
      lines: () => [
        `model     ${session.model}, on this machine`,
        `commands  ${session.commandsSandboxed ? "run in the sandbox, with no network" : "NOT held off the network on this system: each one waits for your yes, so read it before you agree"}`,
        `off       ${PRIVATE_OFF}`,
        ...egress.lines(),
      ],
    },
    memory,
    words,
    setWords: (next) => {
      if (next === words) return;
      words = next;
      session.words = next;
      // The system prompt of the agent in use is never rewritten, so it is told in the conversation.
      if (!session.ownRules) session.agent.steer(next === "plain" ? PLAIN_WORDS_NOTE : TECHNICAL_WORDS_NOTE);
    },
    failFirst: (on) => {
      failFirst = on && !values["no-gate"];
      if (gate) gate.failFirst = failFirst;
    },
    receipt: () => {
      if (session.ownRules) return undefined;
      const start = store?.latest("run");
      // No step that could change the folder was taken since the message, so there is nothing to prove or to read.
      if (start && !store!.broken && store!.list().at(-1) === start) return undefined;
      let files: Receipt["files"] | undefined;
      try {
        files = start && !store!.broken ? store!.changes(start) : undefined;
      } catch {
        files = undefined;
      }
      const receipt = buildReceipt(readTrace(session.traceDir), files);
      try {
        if (receipt) saveReceipt(session.traceDir, receipt);
      } catch {
        // It is shown all the same.
      }
      return receipt;
    },
    undo: () => {
      if (store && !store.broken) return undoStep(store, session.agent);
      const undone = session.agent.undo();
      return undone && { title: undone.checkpoint.label, lines: [...undone.restored.map((p) => `restored ${relative(cwd, p)}`), ...undone.deleted.map((p) => `removed ${relative(cwd, p)}`)] };
    },
    redo: () => (store && !store.broken ? redoStep(store, session.agent) : undefined),
    rewindPoints: () => (store && !store.broken ? rewindPoints(store) : []),
    rewind: (point) => {
      if (!store) throw new Error("Going back is not available in this session.");
      const at = store.list().find((p) => p.id === point);
      const text = (at && sentAt.get(at)) ?? at?.label ?? "";
      return { ...rewindTo(store, session.agent, point), text };
    },
    snapshotNote: () => (session.ownRules ? "Claude Code does the work here under its own rules, so keyser recorded nothing to go back to." : store ? store.broken : "git is not installed, so only edits made with the agent's file tools can be undone, not what its commands changed."),
    moveHistory: (from, to) => {
      if (stores.has(from)) stores.set(to, stores.get(from));
    },
    withInstructions: (task) => {
      // Claude Code reads the project's instruction files itself.
      if (session.ownRules) return task;
      const front = [projectInstructions(cwd, homeDir()), projectOverview(cwd), memory ? memoryBlock(memory) : ""].filter(Boolean).join("\n\n");
      const sent = front ? `${front}\n\n${task}` : task;
      typed.set(sent, task);
      return sent;
    },
    start: async ({ model, messages, checkpointsFor, effort }) => {
      if (effort !== undefined) wanted = effort === null ? undefined : { level: effort, forced: false };
      const traceDir = newTraceDir();
      const next = await build(model ?? session.model, traceDir, checkpointsFor);
      if (messages) next.agent.messages.push(...messages);
      session.agent = next.agent;
      session.ownRules = next.ownRules;
      session.effort = next.effort;
      session.efforts = next.efforts;
      session.effortNote = effortNote;
      session.model = model ?? session.model;
      session.traceDir = traceDir;
      // A new conversation has read nothing yet and started nothing; a continued one may have.
      if (!messages) {
        session.webSeen = false;
        jobs.stopAll();
        browser?.kill();
      }
    },
  };
  live = session;
  return use(session);
}
