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

/**
 * Splits a command line into the commands it chains with `&&`, `||`, `;` or `|`. Undefined when the line does
 * something no list of allowed commands can vouch for: it redirects output, substitutes another command's result,
 * groups commands in brackets, runs one in the background, or its quoting cannot be read the same way by every shell.
 */
export function commandParts(command: string): string[] | undefined {
  const line = command.trim();
  if (!line || /[\n\r`]/.test(line)) return undefined;
  const parts: string[] = [];
  let quote = "";
  let part = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    const next = line[i + 1] ?? "";
    // bash reads a backslash before a quote as an escape and PowerShell does not, so where the quote ends is unknown.
    if (c === "\\" && (next === "'" || next === '"')) return undefined;
    // Both shells run $( ) inside double quotes.
    if (c === "$" && next === "(" && quote !== "'") return undefined;
    if (quote) {
      if (c === quote) quote = "";
      part += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      part += c;
    } else if ("<>(){}".includes(c)) return undefined;
    else if (c === ";" || c === "|" || c === "&") {
      if (c === "&" && next !== "&") return undefined;
      if (c !== ";" && next === c) i++;
      if (!part.trim()) return undefined;
      parts.push(part.trim());
      part = "";
    } else part += c;
  }
  if (quote) return undefined;
  // A line may end with a semicolon, and with nothing else.
  if (part.trim()) parts.push(part.trim());
  else if (!line.endsWith(";") || line.endsWith(";;")) return undefined;
  return parts;
}

/**
 * The part of a command worth remembering as "always allowed": the program, plus its subcommand when it has one.
 * `git status --short` gives `git status`; `ls -la src` gives `ls`; `cd app` gives `cd`.
 */
export function commandPrefix(command: string): string {
  const [program = "", second = ""] = command.trim().split(/\s+/);
  // What follows a change of folder is the folder, never a subcommand.
  if (/^(cd|chdir|pushd|popd|set-location|sl)$/i.test(program)) return program;
  return /^[a-z][a-z0-9-]*$/i.test(second) ? `${program} ${second}` : program;
}

const covers = (part: string, allowed: string[]) => allowed.some((prefix) => part === prefix || part.startsWith(`${prefix} `));

/**
 * True when every command on the line starts with an allowed prefix and nothing else can ride along:
 * `cd app && npm test` passes once both `cd` and `npm test` are allowed.
 */
export function isAllowed(command: string, allowed: string[]): boolean {
  const parts = commandParts(command);
  return parts !== undefined && parts.length > 0 && parts.every((part) => covers(part, allowed));
}

/** Most prefixes one yes may add to the list. A longer chain is read each time. */
const MOST_REMEMBERED = 3;

/**
 * What would have to be allowed for this command to stop asking: one prefix for each command on the line that is
 * not allowed yet. Undefined where remembering is not safe, or would take more than a few.
 */
export function prefixesToAllow(command: string, allowed: string[]): string[] | undefined {
  const parts = commandParts(command);
  if (!parts?.length) return undefined;
  const missing = [...new Set(parts.filter((part) => !covers(part, allowed)).map(commandPrefix))];
  // A prefix that is itself quoted or oddly spelled could cover more than it shows.
  if (!missing.length || missing.length > MOST_REMEMBERED || missing.some((prefix) => !/^[\w.\/:=@+-]+( [\w-]+)?$/.test(prefix))) return undefined;
  return missing;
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
  /** The command prefixes, or the site, that can be allowed from now on, as shown to the user. Absent where remembering it is not safe. */
  remember?: string;
  /** Each thing a "remember" answer adds to the list: several for a line that chains commands, one otherwise. */
  rememberAll?: string[];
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
  const everyTime = unheld || (note && ctx.webSeen);
  // With asking off and no sandbox, the first command after web content still waits. A yes for the chat, or for the
  // command from now on, is kept like any other, so the user is not asked again about what they already allowed.
  const afterWeb = everyTime || (ctx.mode === "full-auto" && ctx.webSeen);
  // Outside tools are remembered one by one: a yes to reading issues is not a yes to closing them.
  const outside = call.name === "tool_call" ? String(call.input.name ?? "") : undefined;
  const key = outside === undefined ? call.name : `tool_call:${outside}`;
  if (!unheld) {
    if ((ctx.always.has(key) && !everyTime) || !needsApproval(ctx.mode, call.name, ctx.sandboxed, ctx.webSeen)) return undefined;
    if (isCommand && isAllowed(command, ctx.allowed)) return undefined;
  }
  const prefixes = !unheld && isCommand ? prefixesToAllow(command, ctx.allowed) : undefined;
  const why = unheld
    ? "Private mode: this system has no sandbox that keeps commands off the network, so a command could send your code anywhere. Read it before you agree."
    : afterWeb && note
    ? "The agent has read from the web in this conversation. A note is read into every later session, so check that it says nothing the web page wanted said."
    : afterWeb
    ? "The agent has read from the web in this conversation, and this system has no sandbox, so commands wait for you even with asking off. Say yes for all commands and this chat will not ask again."
    : ctx.mode === "ask" ? "You are in ask mode, so every change waits for you." : outside !== undefined ? "Outside tools act beyond this folder and its sandbox, so each one waits for you." : "This system has no sandbox to hold commands in, so each one waits for you.";
  return {
    kind: isCommand ? "command" : note ? "note" : outside !== undefined ? "outside" : "change",
    key,
    why,
    // Offered only where remembering it is safe: plain commands, each named, nothing hidden in the line.
    ...(prefixes ? { remember: prefixes.join(", "), rememberAll: prefixes } : {}),
    canStopAsking: !everyTime,
  };
}
