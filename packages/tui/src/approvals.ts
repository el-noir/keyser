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
export function needsApproval(mode: ApprovalMode, tool: string, commandsSandboxed: boolean): boolean {
  if (mode === "full-auto") return false;
  if (mode === "ask") return true;
  if (FILE_TOOLS.has(tool)) return false;
  // A command, or a tool this version does not know: free only when the sandbox holds it.
  return !commandsSandboxed;
}

export const nextMode = (mode: ApprovalMode): ApprovalMode => APPROVAL_MODES[(APPROVAL_MODES.indexOf(mode) + 1) % APPROVAL_MODES.length]!;
