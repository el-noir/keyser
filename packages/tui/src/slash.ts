// The slash commands. Each one is a name, a line of help, and what it does.
import { relative } from "node:path";
import type { Component } from "@earendil-works/pi-tui";
import { APPROVAL_MODES, MODE_HELP, modeChoices, type ApprovalMode } from "./approvals.ts";
import { Panel } from "./panel.ts";
import { when } from "./prompt.ts";
import type { TuiHost } from "./host.ts";
import { bold, dim, yellow } from "./theme.ts";

/** What a command can do to the interface. */
export interface CommandContext {
  host: TuiHost;
  say: (text: string) => void;
  /** Shows a list and returns the chosen value, or undefined when the user backs out. */
  pick: (title: string, items: { value: string; label: string; description?: string }[], above?: Component, keys?: Record<string, string>, filter?: boolean) => Promise<string | undefined>;
  /** Sends a message to the agent as if the user had typed it. */
  send: (text: string) => Promise<void>;
  clear: () => void;
  mode: () => ApprovalMode;
  setMode: (mode: ApprovalMode) => void;
  /** Marks the conversation as new (instructions are sent again) or continued. */
  setFresh: (fresh: boolean) => void;
  usage: () => string;
  /** The last few exchanges of the conversation now loaded, one line each. */
  recap: () => string[];
  quit: () => void;
}

export interface Command {
  name: string;
  description: string;
  argumentHint?: string;
  run: (arg: string, ctx: CommandContext) => Promise<void> | void;
}

const KEYS = `${dim("Keys:")} Enter sends · Shift+Enter adds a line · Esc interrupts the agent · Shift+Tab changes how often it asks · @ completes a file · Ctrl+C twice quits`;

export const COMMANDS: Command[] = [
  {
    name: "help",
    description: "Show the commands and keys",
    run: (_arg, { say }) => say([...COMMANDS.map((c) => `${bold(`/${c.name}`.padEnd(Math.max(...COMMANDS.map((x) => x.name.length)) + 2))} ${c.description}`), "", KEYS, dim("A message typed while the agent works is delivered before its next step.")].join("\n")),
  },
  {
    name: "model",
    description: "Choose the model from a list, keeping the conversation",
    argumentHint: "[provider/model]",
    run: async (arg, { host, say, pick }) => {
      let model: string | undefined = arg;
      if (!model) {
        const choices = await host.models();
        if (!choices.length) return say("No provider listed its models. Name one: /model <provider>/<model>");
        model = await pick("Which model?", choices.map((c) => ({ value: c.id, label: c.id, ...(c.id === host.session.model ? { description: c.note ? `current · ${c.note}` : "current" } : c.note ? { description: c.note } : {}) })), undefined, undefined, true);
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
    run: async (arg, { say, pick, setMode }) => {
      const chosen = arg || (await pick("When should the agent ask?", APPROVAL_MODES.map((m) => ({ value: m, label: m, description: MODE_HELP[m] }))));
      if (!chosen) return;
      if (!APPROVAL_MODES.includes(chosen as ApprovalMode)) return say(`There is no mode "${chosen}". Modes: ${APPROVAL_MODES.join(", ")}.`);
      setMode(chosen as ApprovalMode);
      say(`${chosen}: ${MODE_HELP[chosen as ApprovalMode]}.`);
    },
  },
  {
    name: "permissions",
    description: "Turn asking on or off, and manage commands you always allow",
    run: (_arg, ctx) => permissions(ctx),
  },
  {
    name: "mcp",
    description: "Show the MCP servers and how many tools each one brings",
    run: async (_arg, { host, say }) => {
      say(dim("Checking the servers…"));
      const lines = (await host.mcpStatus?.()) ?? [];
      say(lines.length ? `${lines.join("\n")}\n${dim("Add or remove servers outside the session with: ah mcp add, ah mcp remove")}` : "No MCP servers are set up. Add one outside the session with: ah mcp add <name> -- <command>");
    },
  },
  {
    name: "skills",
    description: "List the skills the agent can load",
    run: (_arg, { host, say }) => {
      const skills = host.skills?.() ?? [];
      say(skills.length ? skills.join("\n") : "No skills yet. Run `ah skills` outside the session to see where to put one.");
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
    run: async (_arg, { host, say, pick, clear, setFresh, recap }) => {
      const sessions = host.sessions();
      if (!sessions.length) return say("No saved conversations for this folder yet.");
      const id = await pick("Continue which conversation?", sessions.slice(0, 50).map((s) => ({ value: s.id, label: s.title || "(untitled)", description: when(s.updated) })));
      if (!id) return;
      const title = await host.resume(id);
      clear();
      setFresh(false);
      // The same few lines `ah -c` shows, so the user can see where the conversation stood.
      say([dim(`Continuing "${title}".`), ...recap()].join("\n"));
    },
  },
  {
    name: "compact",
    description: "Summarise the conversation so far, to make room in a long session",
    run: async (_arg, { host, say }) => {
      const compact = host.session.agent.compact;
      if (!compact) return say("Claude Code keeps its own conversation here and summarises it itself when it grows long.");
      say(dim("Summarising the conversation…"));
      // What it did is said by the same line that reports an automatic summary.
      await compact.call(host.session.agent);
    },
  },
  {
    name: "undo",
    description: "Put back the files the agent last changed",
    run: (_arg, { host, say }) => {
      if (host.session.ownRules) return say("Undo is Claude Code's own here: ah made no checkpoints. Use git, or Claude Code's /rewind in its own session.");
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

/** The permissions screen: how often the agent asks, whether that is the default, and the always-allowed commands. */
async function permissions(ctx: CommandContext): Promise<void> {
  const { host, pick, say } = ctx;
  const sandboxed = host.session.commandsSandboxed;
  const allowed = host.allowed();
  const chosen = await pick("Permissions: when should the agent ask you first?", [
    ...modeChoices(sandboxed).map((c) => ({ ...c, label: `${c.value === ctx.mode() ? "◉" : "○"} ${c.label}` })),
    { value: "allowed", label: `  Commands you always allow (${allowed.length})`, description: allowed.length ? "review or remove them" : "none yet; add one from any permission question" },
    { value: "sites", label: `  Websites the agent may read without asking (${host.allowedSites().length})`, description: host.allowedSites().length ? "review or remove them" : "none yet; add one when it asks to read a page" },
  ]);
  if (!chosen) return;
  if (chosen === "allowed") {
    if (!allowed.length) return say('Nothing is always allowed yet. When the agent asks to run a command, choose "Yes, always allow …" to add it here.');
    const gone = await pick("Stop always allowing which command?", allowed.map((prefix) => ({ value: prefix, label: prefix, description: "enter removes it" })));
    if (!gone) return;
    host.setAllowed(allowed.filter((prefix) => prefix !== gone));
    return say(`"${gone}" will ask again from now on.`);
  }
  if (chosen === "sites") {
    const sites = host.allowedSites();
    if (!sites.length) return say('No website is always allowed yet. When the agent asks to read a page, choose "Yes, and always allow …" to add its site here.');
    const gone = await pick("Stop always allowing which website?", sites.map((site) => ({ value: site, label: site, description: "enter removes it" })));
    if (!gone) return;
    host.setAllowedSites(sites.filter((site) => site !== gone));
    return say(`${gone} will ask again from now on.`);
  }
  const next = chosen as ApprovalMode;
  if (next === "full-auto" && !sandboxed && !(await confirmUnprotected(pick))) return;
  ctx.setMode(next);
  const scope = await pick(`${modeChoices(sandboxed).find((c) => c.value === next)!.label}. For how long?`, [
    { value: "session", label: "This session only" },
    { value: "default", label: "Every session from now on", description: "saved as your default" },
  ]);
  if (scope === "default") say(`Saved as your default in ${host.saveMode(next)}. Change it any time with /permissions.`);
  else say(`${modeChoices(sandboxed).find((c) => c.value === next)!.label}, until you leave. Shift+Tab also switches.`);
}

/** Asked before asking is turned off where no sandbox holds commands, however the user got there. True when they still want it off. */
export async function confirmUnprotected(pick: CommandContext["pick"]): Promise<boolean> {
  const warning = new Panel(yellow(bold("Commands will run unprotected")), yellow, () => [
    "This system has no sandbox. With asking turned off, a command the agent runs can",
    "change or delete anything your account can, and can use the network.",
    "",
    dim("File edits can still be undone with /undo. What commands change cannot."),
  ]);
  return (await pick("", [{ value: "keep", label: "Keep asking before commands" }, { value: "off", label: "Turn asking off anyway" }], warning)) === "off";
}

/** Splits "/model x/y" into the command and its argument. Undefined when the name is not a command. */
export function parseCommand(line: string): { command: Command; arg: string } | undefined {
  const [, name = "", arg = ""] = /^\/(\S+)\s*(.*)$/s.exec(line.trim()) ?? [];
  const command = COMMANDS.find((c) => c.name === name || (name === "exit" && c.name === "quit"));
  return command ? { command, arg: arg.trim() } : undefined;
}
