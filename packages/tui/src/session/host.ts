// What the terminal interface needs from the program around it. The command line implements this, so the interface
// knows nothing about settings files, saved sessions or providers.
import type { GateVerdict } from "@agent-harness/core/proof/gate.ts";
import type { ToolCall, ToolResult } from "@agent-harness/core/types.ts";
import type { ApprovalMode } from "./approvals.ts";

export interface HostSession {
  /** The agent in use. The host replaces it when the model or the conversation changes. */
  agent: Pick<import("@agent-harness/core/loop/agent.ts").Agent, "messages" | "run" | "steer"> & { undo: () => ReturnType<import("@agent-harness/core/loop/agent.ts").Agent["undo"]>; steerHint?: string; compact?: import("@agent-harness/core/loop/agent.ts").Agent["compact"] };
  /** Set when another program does the work under its own rules, in words for the status line. */
  ownRules: string | undefined;
  model: string;
  cwd: string;
  sandboxNote: string;
  commandsSandboxed: boolean;
  /** The command that must pass before the agent may call its work done, when one is set. */
  check: string | undefined;
  approvals: ApprovalMode;
  /** The effort level in force, or undefined when the model takes none. */
  effort: string | undefined;
  /** The levels the current model accepts, lowest first, and the one it uses when none is chosen. */
  efforts: { levels: string[]; default: string | undefined };
  /** Set after a model change when the chosen level could not be kept, in words for the user. */
  effortNote: string | undefined;
  /** True in private mode where nothing keeps commands off the network: every command then waits for the user. */
  privateUnheld?: boolean;
  /** Who the agent writes for. "plain" also explains each command in everyday words before it asks. */
  words?: import("./plainwords.ts").Words;
  /** Changes who the agent writes for, from the next message on. */
  setWords?: (words: import("./plainwords.ts").Words) => void;
  /** True once a web search or page has entered the conversation. */
  webSeen?: boolean;
  /** The interface puts its own display and approval hooks here. */
  ui: {
    onText: (delta: string) => void;
    onToolCall: (name: string, input: Record<string, unknown>) => void;
    onToolResult: (result: ToolResult) => void;
    approve?: (call: ToolCall) => Promise<true | string>;
    onGate?: (verdict: GateVerdict | "checking") => void;
    onCompact?: (result: import("@agent-harness/core/loop/agent.ts").CompactResult | "working") => void;
    onRetry?: (retry: import("@agent-harness/core/loop/ask.ts").Retry) => void;
    onNotice?: (text: string) => void;
    ask?: (question: string, options: string[]) => Promise<string | undefined>;
  };
  front: () => import("@agent-harness/core/loop/agent.ts").Front | undefined;
}

/** What going back did to the folder. */
export interface WentBack {
  title: string;
  lines: string[];
}

export interface ModelChoice {
  id: string;
  /** A few words beside it in the list. */
  note?: string;
}

export interface SettingRow {
  key: string;
  label: string;
  /** The value in force, in words. */
  value: string;
  /** The values to choose from, each with a line on what it means. Absent for a setting another command changes. */
  choices?: { value: string; description: string }[];
  /** True when a change only takes hold in the next session. */
  nextSession?: boolean;
}

export interface SessionEntry {
  id: string;
  title: string;
  updated: string;
  /** Set when a message was being worked on at the last save: in another window right now, or not any more. */
  working?: { live: boolean };
}

export interface TuiHost {
  session: HostSession;
  version: string;
  /** False when the user switched movement off. Unset means on where the terminal can show it. */
  animations?: boolean;
  /** How the session looks: the colour theme, how edits are drawn, and when the task panel shows. */
  look?: { theme?: string | undefined; diff?: string | undefined; panel?: string | undefined };
  /** A message to send as soon as the interface opens. */
  firstTask?: string;
  /** Set when the session continues a saved one. */
  resumedTitle?: string;
  /** Set when that conversation stopped in the middle of work, so the work can be carried on. */
  resumedCutOff?: boolean;
  /** The last conversation in this folder, when it stopped in the middle of work and this is a new one. */
  cutOff?: SessionEntry;
  /** Cut-off work the person let go. It stays saved and is not offered again. */
  settle?: (id: string) => void;
  /**
   * Saves the conversation, with the message that started the work. Called as the work begins and after every step with
   * `working`, and once more when it ends. Throws when it cannot be saved, with the reason in words for the person.
   */
  save: (lastMessage: string, working?: boolean) => void;
  /** Notes something the person typed while the agent worked, which is saved with the next step. */
  heard?: (text: string) => void;
  /**
   * Takes what has to happen before the program ends on a signal, a closed window or a fault. It returns a sentence for
   * the person on what became of the conversation.
   */
  onLeaving?: (close: () => Promise<string | undefined>) => void;
  newSession: () => Promise<void>;
  sessions: () => SessionEntry[];
  /** Loads a saved session and returns its title. */
  resume: (id: string) => Promise<string>;
  /** The models that can be used right now, as <provider>/<model>: the current provider's first, then every other one that is signed in. */
  models: () => Promise<ModelChoice[]>;
  setModel: (model: string) => Promise<void>;
  /** Changes the effort level for this conversation and saves it as the default. null goes back to the model's own default. */
  setEffort: (level: string | null) => Promise<void>;
  /** The saved settings that can be changed from the settings screen, with the value in force. */
  settings: () => SettingRow[];
  /** Saves one setting for later sessions. Returns the file it went to. */
  saveSetting: (key: string, value: string | undefined) => string;
  /** Facts about this session, one per line, for /status. */
  status: () => Promise<string[]>;
  /** Writes the conversation to a Markdown file and returns its path. */
  exportTo: (path?: string) => string;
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
  /** Undoes the agent's last step that changed the folder. Undefined when there is nothing to undo. */
  undo?: () => WentBack | undefined;
  /** Brings back what the last undo or rewind took away. */
  redo?: () => WentBack | undefined;
  /** The earlier messages the session can return to, newest first. */
  rewindPoints?: () => { id: number; label: string; time: string; conversation: boolean }[];
  /** Returns the folder, and the conversation where it still exists, to the moment a message was sent. */
  rewind?: (id: number) => Promise<WentBack & { conversation: boolean; empty: boolean; text: string }>;
  /** Why whole-folder undo is not available, when it is not. */
  historyNote?: () => string | undefined;
  /** Turns test-first proof on or off for the runs that follow. */
  failFirst?: (on: boolean) => void;
  /** The proof receipt of the run that just ended, as labelled rows. Undefined when the run changed nothing. */
  receipt?: () => { proved: boolean; /** True only when a test was seen failing before the change and passing after it. */ testFirst?: boolean; rows: { label: string; lines: string[] }[]; markdown: string } | undefined;
  /** Writes the session as one web page that plays it back, and returns the file's path. */
  replay?: (path?: string) => string;
  /** What one task may cost, and whether this model's price is known so the limit can be kept. */
  budget?: () => { usd: number | undefined; priced: boolean };
  /** Sets the limit for the tasks that follow, or lifts it. With `save`, it becomes the default for every session. */
  setBudget?: (usd: number | undefined, save: boolean) => void;
  /** The security engagement the session is held to: its details, and its findings so far. Absent when the folder has none. */
  scope?: { name: string; locked: boolean; lines: () => string[]; findings: () => string[] };
  /** One line per MCP server: its tool count, or why it could not start. */
  mcpStatus?: () => Promise<string[]>;
  /** Private mode's rows: where requests went and what was refused. Absent when it is off. */
  private?: () => string[];
  /** What is remembered between sessions, as text. Absent where memory is off. */
  memory?: () => string;
  /** Saves a note the user typed, about the project or about them. Throws with the reason when it cannot. */
  remember?: (note: string, user: boolean) => { did: "added" | "replaced" | "known"; note: string };
  /** The skills the agent can load, as "name: description". */
  skills?: () => string[];
  /** The words for a proof check that sent the agent back, and for a reply that was never verified. */
  gateLine: (verdict: GateVerdict) => string;
  unverifiedLine: (reason: NonNullable<GateVerdict["reason"]>) => string;
  /** The words for a conversation that was summarised to make room. */
  compactLine?: (result: import("@agent-harness/core/loop/agent.ts").CompactResult) => string;
  /** The task `/init` sends. */
  initPrompt: string;
}
