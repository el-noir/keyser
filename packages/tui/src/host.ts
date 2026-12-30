// What the terminal interface needs from the program around it. The command line implements this, so the interface
// knows nothing about settings files, saved sessions or providers.
import type { GateVerdict } from "@agent-harness/core/gate.ts";
import type { ToolCall, ToolResult } from "@agent-harness/core/types.ts";
import type { ApprovalMode } from "./approvals.ts";

export interface HostSession {
  /** The agent in use. The host replaces it when the model or the conversation changes. */
  agent: Pick<import("@agent-harness/core/agent.ts").Agent, "messages" | "run" | "steer"> & { undo: () => ReturnType<import("@agent-harness/core/agent.ts").Agent["undo"]>; steerHint?: string; compact?: import("@agent-harness/core/agent.ts").Agent["compact"] };
  /** Set when another program does the work under its own rules, in words for the status line. */
  ownRules: string | undefined;
  model: string;
  cwd: string;
  sandboxNote: string;
  commandsSandboxed: boolean;
  /** The command that must pass before the agent may call its work done, when one is set. */
  check: string | undefined;
  approvals: ApprovalMode;
  /** True once a web search or page has entered the conversation. */
  webSeen?: boolean;
  /** The interface puts its own display and approval hooks here. */
  ui: {
    onText: (delta: string) => void;
    onToolCall: (name: string, input: Record<string, unknown>) => void;
    onToolResult: (result: ToolResult) => void;
    approve?: (call: ToolCall) => Promise<true | string>;
    onGate?: (verdict: GateVerdict | "checking") => void;
    onCompact?: (result: import("@agent-harness/core/agent.ts").CompactResult | "working") => void;
    ask?: (question: string, options: string[]) => Promise<string | undefined>;
  };
  withInstructions: (task: string) => string;
}

export interface ModelChoice {
  id: string;
  /** A few words beside it in the list. */
  note?: string;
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
  /** The models that can be used right now, as <provider>/<model>: the current provider's first, then every other one that is signed in. */
  models: () => Promise<ModelChoice[]>;
  setModel: (model: string) => Promise<void>;
  /** What changed in the working folder, as text. */
  diff: () => Promise<string>;
  /** Saves the approval mode as the user's default for every later session. Returns the file it went to. */
  saveMode: (mode: ApprovalMode) => string;
  /** Commands the user chose to always allow, as prefixes such as "git status". Kept for later sessions. */
  allowed: () => string[];
  setAllowed: (prefixes: string[]) => void;
  /** Websites the agent may read without a question, as host names. Kept for later sessions. */
  allowedSites: () => string[];
  setAllowedSites: (hosts: string[]) => void;
  /** One line per MCP server: its tool count, or why it could not start. */
  mcpStatus?: () => Promise<string[]>;
  /** The skills the agent can load, as "name: description". */
  skills?: () => string[];
  /** The words for a proof check that sent the agent back, and for a reply that was never verified. */
  gateLine: (verdict: GateVerdict) => string;
  unverifiedLine: (reason: NonNullable<GateVerdict["reason"]>) => string;
  /** The words for a conversation that was summarised to make room. */
  compactLine?: (result: import("@agent-harness/core/agent.ts").CompactResult) => string;
  /** The task `/init` sends. */
  initPrompt: string;
}
