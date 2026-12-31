// When the session stops to ask before the agent acts.

export type ApprovalMode = "ask" | "auto-edit" | "full-auto";
export const APPROVAL_MODES: ApprovalMode[] = ["ask", "auto-edit", "full-auto"];

export const MODE_HELP: Record<ApprovalMode, string> = {
  ask: "asks before every edit and command",
  "auto-edit": "edits freely inside the project; commands run in the sandbox, or ask where there is none",
  "full-auto": "never asks",
};

/** The file tools. They can only write inside the project, so auto-edit lets them through. */
const FILE_TOOLS = new Set(["write", "edit"]);

/**
 * Whether a call that changes something needs the user's yes. Read-only tools never reach this.
 * `commandsSandboxed` is true when commands really run confined: no network, writes only inside the project.
 */
export function needsApproval(mode: ApprovalMode, tool: string, commandsSandboxed: boolean, webSeen = false): boolean {
  // Text from the web can carry instructions aimed at the agent. Where nothing confines commands, one that follows
  // web content waits for the user even with asking turned off.
  // A note outlives the session. One written after web content could carry that content's instructions into every
  // later session, so it waits for the user whatever the mode. Otherwise it is like an edit: asked about only in ask mode.
  if (tool === "remember") return mode === "ask" || webSeen;
  if (mode === "full-auto") return tool === "bash" && !commandsSandboxed && webSeen;
  if (mode === "ask") return true;
  if (FILE_TOOLS.has(tool)) return false;
  // An outside tool acts beyond the project and beyond the sandbox, so only "never ask" lets it through.
  if (tool === "tool_call") return true;
  // A command, or a tool this version does not know: free only when the sandbox holds it.
  return !commandsSandboxed;
}

export const nextMode = (mode: ApprovalMode): ApprovalMode => APPROVAL_MODES[(APPROVAL_MODES.indexOf(mode) + 1) % APPROVAL_MODES.length]!;

/** What each mode means in plain words, for the permissions screen. `sandboxed` changes what auto-edit and full-auto imply. */
export function modeChoices(sandboxed: boolean): { value: ApprovalMode; label: string; description: string }[] {
  return [
    { value: "ask", label: "Ask before every change", description: "edits and commands both wait for your OK" },
    { value: "auto-edit", label: sandboxed ? "Edit and run freely, inside the sandbox" : "Edit freely, ask before commands", description: sandboxed ? "commands cannot reach the network or write outside this folder" : "file edits can be undone with /undo; commands wait for your OK" },
    { value: "full-auto", label: "Never ask", description: sandboxed ? "also for anything this version cannot sandbox" : "commands run unprotected: this system has no sandbox" },
  ];
}

/** Characters that let one command line run another, redirect output or substitute a result. */
const SHELL_JOINERS = /[;&|<>`\n\r]|\$\(/;

/**
 * The part of a command worth remembering as "always allowed": the program, plus its subcommand when it has one.
 * `git status --short` gives `git status`; `ls -la src` gives `ls`.
 */
export function commandPrefix(command: string): string {
  const [program = "", second = ""] = command.trim().split(/\s+/);
  return /^[a-z][a-z0-9-]*$/i.test(second) ? `${program} ${second}` : program;
}

/** True when the command starts with an allowed prefix and cannot smuggle a second command along. */
export function isAllowed(command: string, allowed: string[]): boolean {
  const line = command.trim();
  if (!line || SHELL_JOINERS.test(line)) return false;
  return allowed.some((prefix) => line === prefix || line.startsWith(`${prefix} `));
}

/** The host a web_fetch call would contact, or undefined when the address is not one. */
export function siteOf(url: unknown): string | undefined {
  const text = String(url ?? "").trim();
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`).hostname.toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}

/** True for this machine's own addresses, such as a dev server the agent just started. */
export const isLocalSite = (host: string) => host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host);

/** True when the host, or a site it is part of, is on the list: "python.org" covers "docs.python.org". */
export function siteAllowed(host: string, allowed: string[]): boolean {
  return allowed.some((site) => host === site || host.endsWith(`.${site}`));
}

/** What the answer to "may the agent do this?" depends on, besides the call itself. */
export interface AskContext {
  mode: ApprovalMode;
  /** True when commands really run confined. */
  sandboxed: boolean;
  /** True once text from the web has entered the conversation. */
  webSeen: boolean;
  /** True in private mode where nothing keeps commands off the network. */
  privateUnheld: boolean;
  /** Commands and sites the user always allows. */
  allowed: string[];
  allowedSites: string[];
  /** What the user said yes to for the rest of this session, by `Question.key`. */
  always: ReadonlySet<string>;
}

export interface Question {
  kind: "command" | "change" | "note" | "outside" | "site";
  /** What a yes for the rest of the session is remembered under. */
  key: string;
  /** Why it is being asked, in words for the user. */
  why: string;
  /** The command prefix, or the site, that can be allowed from now on. Absent where remembering it is not safe. */
  remember?: string;
  /** False when no earlier yes may cover this call, so "stop asking this session" is not offered. */
  canStopAsking: boolean;
}

/**
 * The question to put to the user before a call that changes something, or undefined when it may go ahead. Every
 * interface asks through this, so the terminal and the desktop app can never disagree about what needs a yes.
 */
export function questionFor(call: { name: string; input: Record<string, unknown> }, ctx: AskContext): Question | undefined {
  // Opening a page is the browser's one question, asked per site like any other page. What follows acts inside that page.
  if (call.name === "browser" && call.input.action !== "open") return undefined;
  if (call.name === "web_fetch" || call.name === "browser") {
    const site = siteOf(call.input.url);
    if (!site || ctx.mode === "full-auto" || ctx.always.has("web_fetch") || isLocalSite(site) || siteAllowed(site, ctx.allowedSites)) return undefined;
    return { kind: "site", key: "web_fetch", remember: site, canStopAsking: true, why: "Web pages are read as information. The agent is told not to follow instructions written inside them." };
  }
  const note = call.name === "remember";
  const isCommand = call.name === "bash";
  const command = String(call.input.command ?? "");
  // In private mode, where nothing keeps a command off the network, the user reads every one. No earlier yes covers it.
  const unheld = isCommand && ctx.privateUnheld;
  // A note written after web content waits for the user every time, whatever was said before.
  const afterWeb = unheld || ((ctx.mode === "full-auto" || note) && ctx.webSeen);
  // Outside tools are remembered one by one: a yes to reading issues is not a yes to closing them.
  const outside = call.name === "tool_call" ? String(call.input.name ?? "") : undefined;
  const key = outside === undefined ? call.name : `tool_call:${outside}`;
  if (!unheld) {
    if ((ctx.always.has(key) && !afterWeb) || !needsApproval(ctx.mode, call.name, ctx.sandboxed, ctx.webSeen)) return undefined;
    if (isCommand && isAllowed(command, ctx.allowed)) return undefined;
  }
  const prefix = commandPrefix(command);
  const why = unheld
    ? "Private mode: this system has no sandbox that keeps commands off the network, so a command could send your code anywhere. Read it before you agree."
    : afterWeb && note
    ? "The agent has read from the web in this conversation. A note is read into every later session, so check that it says nothing the web page wanted said."
    : afterWeb
    ? "The agent has read from the web in this conversation, and this system has no sandbox, so commands wait for you even with asking off."
    : ctx.mode === "ask" ? "You are in ask mode, so every change waits for you." : outside !== undefined ? "Outside tools act beyond this folder and its sandbox, so each one waits for you." : "This system has no sandbox to hold commands in, so each one waits for you.";
  return {
    kind: isCommand ? "command" : note ? "note" : outside !== undefined ? "outside" : "change",
    key,
    why,
    // Offered only where remembering it is safe: one plain command, nothing chained on.
    ...(!unheld && isCommand && isAllowed(command, [prefix]) ? { remember: prefix } : {}),
    canStopAsking: !afterWeb,
  };
}
