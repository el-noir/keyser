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
