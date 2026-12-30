// What the terminal interface needs from the program around it. The command line implements this, so the interface
// knows nothing about settings files, saved sessions or providers.
import type { Agent } from "@agent-harness/core/agent.ts";
import type { ToolCall, ToolResult } from "@agent-harness/core/types.ts";
import type { ApprovalMode } from "./approvals.ts";

export interface HostSession {
  /** The agent in use. The host replaces it when the model or the conversation changes. */
  agent: Agent;
  model: string;
  cwd: string;
  sandboxNote: string;
  commandsSandboxed: boolean;
  approvals: ApprovalMode;
  /** The interface puts its own display and approval hooks here. */
  ui: {
    onText: (delta: string) => void;
    onToolCall: (name: string, input: Record<string, unknown>) => void;
    onToolResult: (result: ToolResult) => void;
    approve?: (call: ToolCall) => Promise<true | string>;
  };
  withInstructions: (task: string) => string;
}

export interface SessionEntry {
  id: string;
  title: string;
  updated: string;
}

export interface TuiHost {
  session: HostSession;
  version: string;
  /** A message to send as soon as the interface opens. */
  firstTask?: string;
  /** Set when the session continues a saved one. */
  resumedTitle?: string;
  /** Saves the conversation. Called after every reply, with the message that started it. */
  save: (lastMessage: string) => void;
  newSession: () => Promise<void>;
  sessions: () => SessionEntry[];
  /** Loads a saved session and returns its title. */
  resume: (id: string) => Promise<string>;
  /** The models the current provider serves, as <provider>/<model>. */
  models: () => Promise<string[]>;
  setModel: (model: string) => Promise<void>;
  /** What changed in the working folder, as text. */
  diff: () => Promise<string>;
  /** Saves the approval mode as the user's default for every later session. Returns the file it went to. */
  saveMode: (mode: ApprovalMode) => string;
  /** Commands the user chose to always allow, as prefixes such as "git status". Kept for later sessions. */
  allowed: () => string[];
  setAllowed: (prefixes: string[]) => void;
  /** The task `/init` sends. */
  initPrompt: string;
}
