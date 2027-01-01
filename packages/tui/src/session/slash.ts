// The slash commands. Each one is a name, a line of help, and what it does.
import { relative } from "node:path";
import type { Component } from "@earendil-works/pi-tui";
import { APPROVAL_MODES, MODE_HELP, modeChoices, type ApprovalMode } from "./approvals.ts";
import { Panel } from "../components/panel.ts";
import { when } from "../setup/prompt.ts";
import type { TuiHost } from "./host.ts";
import { bold, dim, yellow, THEMES, theme } from "../style/theme.ts";

/** What a command can do to the interface. */
export interface CommandContext {
  host: TuiHost;
  say: (text: string) => void;
  /** Shows a list and returns the chosen value, or undefined when the user backs out. */
  pick: (title: string, items: { value: string; label: string; description?: string }[], above?: Component, keys?: Record<string, string>, filter?: boolean, startAt?: string) => Promise<string | undefined>;
  /** Sends a message to the agent as if the user had typed it. */
  send: (text: string) => Promise<void>;
  clear: () => void;
  mode: () => ApprovalMode;
  setMode: (mode: ApprovalMode) => void;
  /** Puts text in the box the user types in. */
  setInput: (text: string) => void;
  /** Marks the conversation as new (instructions are sent again) or continued. */
  setFresh: (fresh: boolean) => void;
  usage: () => string;
  /** The last few exchanges of the conversation now loaded, one line each. */
  recap: () => string[];
  quit: () => void;
  /** Applies a setting that changes how the session looks (theme, diff, panel) straight away. Returns what took hold. */
  look: (key: string, value: string) => string;
}

export interface Command {
  name: string;
  description: string;
  argumentHint?: string;
  run: (arg: string, ctx: CommandContext) => Promise<void> | void;
}

const keys = () => `${dim("Keys:")} Enter sends · Shift+Enter adds a line · Esc interrupts the agent · Shift+Tab changes how often it asks · @ completes a file · Ctrl+C twice quits`;

export const COMMANDS: Command[] = [
  {
    name: "help",
    description: "Show the commands and keys",
    run: (_arg, { say }) => say([...COMMANDS.map((c) => `${bold(`/${c.name}`.padEnd(Math.max(...COMMANDS.map((x) => x.name.length)) + 2))} ${c.description}`), "", keys(), dim("A message typed while the agent works is delivered before its next step.")].join("\n")),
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
      const s = host.session;
      say(`Now using ${model}${s.effort ? `, effort ${s.effort}` : ""}.${s.effortNote ? `\n${yellow(s.effortNote)}` : ""}`);
    },
  },
  {
    name: "effort",
    description: "Choose how hard the model thinks",
    argumentHint: "[level]",
    run: (arg, ctx) => effort(arg, ctx),
  },
  {
    name: "words",
    description: "Plain words for people who do not write code, or technical words",
    argumentHint: "[plain|technical]",
    run: async (arg, { host, say, pick }) => {
      const session = host.session;
      if (!session.setWords) return say("This session cannot change how it talks.");
      const now = session.words ?? "technical";
      const chosen = arg || (await pick("Words", [
        { value: "plain", label: "plain", description: `everyday words, each command explained before you say yes, the receipt in plain words${now === "plain" ? " · in use" : ""}` },
        { value: "technical", label: "technical", description: `short and exact, for people who write code${now === "technical" ? " · in use" : ""}` },
      ]));
      if (!chosen) return;
      if (chosen !== "plain" && chosen !== "technical") return say("Choose plain or technical: /words plain");
      session.setWords(chosen);
      say(`${chosen === "plain" ? "Plain words from here on: the agent writes for someone who does not code, and each command is explained before you are asked." : "Technical words from here on."} Saved in ${host.saveSetting("words", chosen)}.`);
    },
  },
  {
    name: "settings",
    description: "See and change every setting in one place",
    run: (_arg, ctx) => settings(ctx),
  },
  {
    name: "theme",
    description: "Choose the colours of the interface",
    argumentHint: `[${THEMES.map((t) => t.value).join("|")}]`,
    run: async (arg, { host, say, pick, look }) => {
      const chosen = arg || (await pick("Which colours?", THEMES.map((t) => ({ value: t.value, label: t.value, description: t.description })), undefined, undefined, false, theme()));
      if (!chosen) return;
      if (!THEMES.some((t) => t.value === chosen)) return say(`There is no theme "${chosen}". Themes: ${THEMES.map((t) => t.value).join(", ")}.`);
      const took = look("theme", chosen);
      say(took === chosen ? `Theme: ${chosen}. Saved in ${host.saveSetting("theme", chosen)}.` : yellow(`This terminal does not say it shows full colour, so the ${chosen} theme cannot be drawn here. Staying on ${took}.`));
    },
  },
  {
    name: "status",
    description: "Show the model, sign-in, folder and safety in use",
    run: async (_arg, { host, say }) => say((await host.status()).join("\n")),
  },
  {
    name: "export",
    description: "Save this conversation as a Markdown file",
    argumentHint: "[file]",
    run: (arg, { host, say }) => {
      try {
        say(`Saved the conversation to ${host.exportTo(arg || undefined)}`);
      } catch (err) {
        say(yellow(`Could not save it: ${err instanceof Error ? err.message : String(err)}`));
      }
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
      say(lines.length ? `${lines.join("\n")}\n${dim("Add or remove servers outside the session with: keyser mcp add, keyser mcp remove")}` : "No MCP servers are set up. Add one outside the session with: keyser mcp add <name> -- <command>");
    },
  },
  {
    name: "private",
    description: "Private mode: where requests went, and what was refused",
    run: (_arg, { host, say }) => say(host.private ? host.private().join("\n") : "Private mode is off. Start with `keyser --private`, or turn it on for good with: keyser config set private on"),
  },
  {
    name: "memory",
    description: "Show what is remembered between sessions",
    run: (_arg, { host, say }) => say(host.memory ? `${host.memory()}\n${dim("/remember <note> adds one. keyser memory forget <words> removes one. The files are plain text you can edit.")}` : "Memory is off here. Turn it on with: keyser config set memory on"),
  },
  {
    name: "remember",
    description: "Remember something for later sessions: about this project, or with \"me:\" about you",
    argumentHint: "<note>",
    run: (arg, { host, say }) => {
      if (!host.remember) return say("Memory is off here. Turn it on with: keyser config set memory on");
      const user = /^me:\s*/i.test(arg);
      const note = arg.replace(/^me:\s*/i, "").trim();
      if (!note) return say("Say what to remember: /remember the tests need Docker running. Start with \"me:\" for something about you: /remember me: I prefer small commits");
      try {
        const added = host.remember(note, user);
        say(added.did === "known" ? "That is already remembered." : `Remembered ${user ? "about you" : "about this project"}: ${added.note}`);
      } catch (e) {
        say(yellow(e instanceof Error ? e.message : String(e)));
      }
    },
  },
  {
    name: "skills",
    description: "List the skills the agent can load",
    run: (_arg, { host, say }) => {
      const skills = host.skills?.() ?? [];
      say(skills.length ? skills.join("\n") : "No skills yet. Run `keyser skills` outside the session to see where to put one.");
    },
  },
  {
    name: "new",
    description: "Start a new conversation (/clear does the same)",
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
      const id = await pick("Continue which conversation?", sessions.slice(0, 50).map((s) => ({ value: s.id, label: s.title || "(untitled)", description: `${when(s.updated)}${s.working?.live ? " · being worked on in another window" : s.working ? " · cut off" : ""}` })));
      if (!id) return;
      const title = await host.resume(id);
      clear();
      setFresh(false);
      // The same few lines `keyser -c` shows, so the user can see where the conversation stood.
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
    description: "Put the folder back to before the agent's last step, commands included",
    run: (_arg, { host, say }) => {
      if (host.session.ownRules) return say("Undo is Claude Code's own here: keyser made no checkpoints. Use git, or Claude Code's /rewind in its own session.");
      const note = host.historyNote?.();
      const undone = host.undo ? host.undo() : legacyUndo(host);
      if (!undone) return say(`Nothing to undo.${note ? ` ${note}` : ""}`);
      say(`Undid: ${undone.title}\n${undone.lines.join("\n")}\n${dim(note ?? "The agent is told on its next step. /redo brings it back, /rewind goes further.")}`);
    },
  },
  {
    name: "redo",
    description: "Bring back what the last /undo or /rewind took away",
    run: (_arg, { host, say }) => {
      const redone = host.redo?.();
      if (!redone) return say(`Nothing to bring back.${host.historyNote?.() ? ` ${host.historyNote!()}` : ""}`);
      say(`Brought back ${redone.title}:\n${redone.lines.join("\n") || dim("no files differed")}`);
    },
  },
  {
    name: "rewind",
    description: "Go back to an earlier message: files and conversation as they were, to try another way",
    run: async (_arg, { host, say, pick, clear, setFresh, setInput, recap }) => {
      const points = host.rewindPoints?.() ?? [];
      if (!points.length) return say(`There is no earlier message to go back to yet.${host.historyNote?.() ? ` ${host.historyNote!()}` : ""}`);
      const chosen = await pick("Go back to just before which message?", points.map((p) => ({ value: String(p.id), label: p.label || "(empty message)", description: `${when(p.time)}${p.conversation ? "" : " · files only"}` })));
      if (!chosen) return;
      const back = await host.rewind!(Number(chosen));
      if (back.conversation) {
        clear();
        setFresh(back.empty);
        setInput(back.text);
        say([dim(`Back to just before "${back.title}". Your message is in the box below: change it and press Enter to try another way.`), ...recap(), ...back.lines, dim("The conversation you left is still saved: /resume lists it. /redo brings its files back.")].filter(Boolean).join("\n"));
      } else {
        say(`The folder is back to how it was when you wrote "${back.title}".\n${back.lines.join("\n")}\n${dim("The conversation from then was summarised and could not go back, so the agent is told what changed. /redo reverses this.")}`);
      }
    },
  },
  {
    name: "fix",
    description: "Fix a bug test-first: a test must fail before the change and pass after it",
    argumentHint: "<what is wrong>",
    run: async (arg, { host, say, send }) => {
      if (!arg) return say("Say what is wrong: /fix <the bug>. The agent must show a test failing before its change and passing after it.");
      if (!host.failFirst) return say("Test-first proof is not available in this session.");
      host.failFirst(true);
      try {
        await send(arg);
      } finally {
        host.failFirst(false);
      }
    },
  },
  {
    name: "receipt",
    description: "Show the proof receipt of the last task again, or save it as Markdown",
    argumentHint: "[md]",
    run: (arg, { host, say }) => {
      const receipt = host.receipt?.();
      if (!receipt) return say("No receipt yet: the last task changed no files.");
      if (arg === "md") return say(receipt.markdown);
      const width = Math.max(...receipt.rows.map((r) => r.label.length));
      say(receipt.rows.flatMap((r) => r.lines.map((line, i) => `${bold((i ? "" : r.label).padEnd(width))}  ${line}`)).join("\n") + `\n${dim("/receipt md prints it as Markdown for a pull request.")}`);
    },
  },
  {
    name: "replay",
    description: "Save this session as one web page that plays it back, to share",
    argumentHint: "[file]",
    run: (arg, { host, say }) => {
      if (!host.replay) return say("Replay is not available in this session.");
      try {
        say(`Saved the replay to ${host.replay(arg || undefined)}\n${dim("Open it in any browser. Things that looked like keys or passwords were hidden; read it through before you share it.")}`);
      } catch (err) {
        say(yellow(`Could not save it: ${err instanceof Error ? err.message : String(err)}`));
      }
    },
  },
  {
    name: "scope",
    description: "Show the security engagement this session is held to, and what was let through or refused",
    run: (_arg, { host, say }) => say(host.scope ? host.scope.lines().join("\n") : "No security engagement is set for this folder, so this session runs as usual. Outside the session, `keyser scope set` holds sessions here to the systems you have permission to test."),
  },
  {
    name: "findings",
    description: "List the findings so far: confirmed ones had their proof re-run by the harness",
    run: (_arg, { host, say }) => say(host.scope ? `${host.scope.findings().join("\n")}\n${dim("Outside the session, `keyser report` writes them up.")}` : "Findings belong to a security engagement, and this folder has none."),
  },
  {
    name: "diff",
    description: "Show what has changed in this folder",
    run: async (_arg, { host, say }) => say((await host.diff()) || "No changes."),
  },
  {
    name: "budget",
    description: "Limit what one task may cost: /budget 0.50, /budget off. Add \"save\" to keep it for every session",
    run: (arg, { host, say }) => {
      if (!host.budget || !host.setBudget) return say("A budget is not available in this session.");
      const [word = "", extra] = arg.trim().split(/\s+/);
      const now = host.budget();
      const unpriced = now.priced ? "" : "\nThis model's price is not known, so the limit cannot be kept with it.";
      if (!word) return say(`${now.usd === undefined ? "No budget is set: a task runs until it is done." : `Each task may cost up to $${now.usd.toFixed(2)}. The agent is told to wrap up at four fifths of it and is stopped at the limit.`}${unpriced}\nTo change: /budget <dollars>, or /budget off.`);
      const usd = word === "off" ? undefined : Number(word.replace(/^\$/, ""));
      if (usd !== undefined && !(usd > 0)) return say("Give an amount in US dollars, such as /budget 0.50, or /budget off.");
      host.setBudget(usd, extra === "save");
      say(`${usd === undefined ? "No budget now: a task runs until it is done." : `Each task may now cost up to $${usd.toFixed(2)}.`}${extra === "save" ? " Saved as your default." : " For this session; add \"save\" to keep it."}${usd === undefined ? "" : unpriced}`);
    },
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

/** Undo for a host that offers no folder history: the agent's own record of its file edits. */
function legacyUndo(host: TuiHost) {
  const undone = host.session.agent.undo();
  const cwd = host.session.cwd;
  return undone && { title: undone.checkpoint.label, lines: [...undone.restored.map((p) => `restored ${relative(cwd, p)}`), ...undone.deleted.map((p) => `removed ${relative(cwd, p)}`)] };
}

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
    "change or delete anything your account can, and can use the network. That",
    "includes a command that a web page it read talks it into.",
    "",
    dim("File edits can still be undone with /undo. What commands change cannot."),
  ]);
  return (await pick("", [{ value: "keep", label: "Keep asking before commands" }, { value: "off", label: "Turn asking off anyway" }], warning)) === "off";
}

/** Splits "/model x/y" into the command and its argument. Undefined when the name is not a command. */
export function parseCommand(line: string): { command: Command; arg: string } | undefined {
  const [, name = "", arg = ""] = /^\/(\S+)\s*(.*)$/s.exec(line.trim()) ?? [];
  const command = COMMANDS.find((c) => c.name === name || (name === "exit" && c.name === "quit") || (name === "clear" && c.name === "new"));
  return command ? { command, arg: arg.trim() } : undefined;
}

/** What each effort level means, in a few words. A level not listed here is shown by its name alone. */
export const EFFORT_HELP: Record<string, string> = {
  none: "no thinking: fastest and cheapest",
  minimal: "barely any thinking",
  low: "quick, for simple changes",
  medium: "balanced speed and care",
  high: "thorough, for hard problems",
  xhigh: "extra thorough: slower and costs more",
  max: "everything the model has: slowest and most costly",
};

/** `/effort`: only the levels the current model accepts, with the one in use and the model's default marked. */
export async function effort(arg: string, { host, say, pick }: CommandContext): Promise<void> {
  const { levels, default: usual } = host.session.efforts;
  if (!levels.length) return say(`${host.session.model} has no effort setting. Models that have one show their levels here.`);
  const current = host.session.effort;
  const note = (level: string) => [EFFORT_HELP[level], level === current ? "in use" : "", level === usual ? "this model's default" : ""].filter(Boolean).join(" · ");
  const chosen = arg || (await pick(`How hard should ${host.session.model.split("/").pop()} think?`, levels.map((level) => ({ value: level, label: level, description: note(level) })), undefined, undefined, false, current));
  if (!chosen) return;
  if (!levels.includes(chosen)) return say(`${host.session.model} does not take "${chosen}". It takes: ${levels.join(", ")}.`);
  if (chosen === current) return say(`Effort is already ${chosen}.`);
  await host.setEffort(chosen);
  say(`Effort is now ${chosen}${EFFORT_HELP[chosen] ? `: ${EFFORT_HELP[chosen]}` : ""}. Saved as your default.`);
}

/** `/settings`: every setting in one list. Choosing one opens its own list; Esc comes back out. */
export async function settings(ctx: CommandContext): Promise<void> {
  const { host, say, pick } = ctx;
  for (;;) {
    const rows = host.settings();
    const width = Math.max(...rows.map((r) => r.label.length));
    const key = await pick("Settings", rows.map((r) => ({ value: r.key, label: `${r.label.padEnd(width)}  ${r.value}`, description: r.nextSession ? "takes hold in the next session" : "" })));
    const row = rows.find((r) => r.key === key);
    if (!row) return;
    if (row.key === "model") await COMMANDS.find((c) => c.name === "model")!.run("", ctx);
    else if (row.key === "effort") await effort("", ctx);
    else if (row.key === "approvals") await permissions(ctx);
    else if (row.choices) {
      const value = await pick(row.label, row.choices.map((c) => ({ value: c.value, label: c.value, description: c.description })));
      if (value) {
        if (row.key === "words") host.session.setWords?.(value as "plain" | "technical");
        const took = ctx.look(row.key, value);
        say(`${row.label}: ${value}. Saved in ${host.saveSetting(row.key, value)}${row.nextSession ? "; it takes hold in the next session." : "."}${took && took !== value ? ` This terminal does not say it shows full colour, so it stays on ${took}.` : ""}`);
      }
    }
  }
}
