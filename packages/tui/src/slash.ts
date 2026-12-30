// The slash commands. Each one is a name, a line of help, and what it does.
import { relative } from "node:path";
import { APPROVAL_MODES, MODE_HELP, type ApprovalMode } from "./approvals.ts";
import type { TuiHost } from "./host.ts";
import { bold, dim } from "./theme.ts";

/** What a command can do to the interface. */
export interface CommandContext {
  host: TuiHost;
  say: (text: string) => void;
  /** Shows a list and returns the chosen value, or undefined when the user backs out. */
  pick: (title: string, items: { value: string; label: string; description?: string }[]) => Promise<string | undefined>;
  /** Sends a message to the agent as if the user had typed it. */
  send: (text: string) => Promise<void>;
  clear: () => void;
  mode: () => ApprovalMode;
  setMode: (mode: ApprovalMode) => void;
  /** Marks the conversation as new (instructions are sent again) or continued. */
  setFresh: (fresh: boolean) => void;
  usage: () => string;
  quit: () => void;
}

export interface Command {
  name: string;
  description: string;
  argumentHint?: string;
  run: (arg: string, ctx: CommandContext) => Promise<void> | void;
}

const KEYS = `${dim("Keys:")} Enter sends · Shift+Enter adds a line · Esc interrupts the agent · Shift+Tab changes when it asks · @ completes a file · Ctrl+C twice quits`;

export const COMMANDS: Command[] = [
  {
    name: "help",
    description: "Show the commands and keys",
    run: (_arg, { say }) => say([...COMMANDS.map((c) => `${bold(`/${c.name}`.padEnd(9))} ${c.description}`), "", KEYS, dim("A message typed while the agent works is delivered before its next step.")].join("\n")),
  },
  {
    name: "model",
    description: "Switch model, keeping the conversation",
    argumentHint: "[provider/model]",
    run: async (arg, { host, say, pick }) => {
      let model: string | undefined = arg;
      if (!model) {
        const ids = await host.models();
        if (!ids.length) return say("This provider lists no models. Name one: /model <provider>/<model>");
        model = await pick("Switch to which model?", ids.map((id) => ({ value: id, label: id, ...(id === host.session.model ? { description: "current" } : {}) })));
      }
      if (!model) return;
      await host.setModel(model);
      say(`Now using ${model}.`);
    },
  },
  {
    name: "mode",
    description: "Choose when the agent asks before acting",
    argumentHint: "[ask|auto-edit|full-auto]",
    run: async (arg, { say, pick, mode, setMode }) => {
      const chosen = arg || (await pick("When should the agent ask?", APPROVAL_MODES.map((m) => ({ value: m, label: m, description: MODE_HELP[m] }))));
      if (!chosen) return;
      if (!APPROVAL_MODES.includes(chosen as ApprovalMode)) return say(`There is no mode "${chosen}". Modes: ${APPROVAL_MODES.join(", ")}.`);
      setMode(chosen as ApprovalMode);
      say(`${chosen}: ${MODE_HELP[chosen as ApprovalMode]}.${chosen === mode() ? "" : ""}`);
    },
  },
  {
    name: "new",
    description: "Start a new conversation",
    run: async (_arg, { host, say, clear, setFresh }) => {
      await host.newSession();
      clear();
      setFresh(true);
      say("New conversation. The last one is saved; /resume brings it back.");
    },
  },
  {
    name: "resume",
    description: "Continue an earlier conversation from this folder",
    run: async (_arg, { host, say, pick, clear, setFresh }) => {
      const sessions = host.sessions();
      if (!sessions.length) return say("No saved conversations for this folder yet.");
      const id = await pick("Continue which conversation?", sessions.slice(0, 50).map((s) => ({ value: s.id, label: s.title || "(untitled)", description: s.updated.slice(0, 16).replace("T", " ") })));
      if (!id) return;
      const title = await host.resume(id);
      clear();
      setFresh(false);
      say(`Continuing "${title}".`);
    },
  },
  {
    name: "undo",
    description: "Put back the files the agent last changed",
    run: (_arg, { host, say }) => {
      const undone = host.session.agent.undo();
      if (!undone) return say("Nothing to undo. Only changes the agent made with its file tools are tracked, not what its commands changed.");
      const cwd = host.session.cwd;
      const lines = [...undone.restored.map((p) => `restored ${relative(cwd, p)}`), ...undone.deleted.map((p) => `removed ${relative(cwd, p)}`)];
      say(`Undid ${undone.checkpoint.label}:\n${lines.join("\n")}\n${dim("The agent is told on its next step. Changes made by commands are not tracked.")}`);
    },
  },
  {
    name: "diff",
    description: "Show what has changed in this folder",
    run: async (_arg, { host, say }) => say((await host.diff()) || "No changes."),
  },
  {
    name: "cost",
    description: "Show tokens and cost so far",
    run: (_arg, { say, usage }) => say(usage()),
  },
  {
    name: "init",
    description: "Have the agent write AGENTS.md for this project",
    run: (_arg, { host, send }) => send(host.initPrompt),
  },
  {
    name: "quit",
    description: "Leave. The conversation is saved",
    run: (_arg, { quit }) => quit(),
  },
];

/** Splits "/model x/y" into the command and its argument. Undefined when the name is not a command. */
export function parseCommand(line: string): { command: Command; arg: string } | undefined {
  const [, name = "", arg = ""] = /^\/(\S+)\s*(.*)$/s.exec(line.trim()) ?? [];
  const command = COMMANDS.find((c) => c.name === name || (name === "exit" && c.name === "quit"));
  return command ? { command, arg: arg.trim() } : undefined;
}
