// The interactive session: `keyser`, `keyser "first message"`, `keyser -c` to continue the last one here, `keyser -r` to pick one.
// In a terminal it opens the full interface; with --plain, or when input or output is piped, it reads line by line.
import { spawnSync } from "node:child_process";
import { loadProviders, resolveCredentials } from "@agent-harness/core/providers/registry.ts";
import { runTui } from "@agent-harness/tui/session/app.ts";
import { pickOne, when } from "@agent-harness/tui/setup/prompt.ts";
import { THEMES } from "@agent-harness/tui/style/theme.ts";
import { CLAUDE_CODE, CLAUDE_CODE_CHOICES, claudeCodeStatus } from "../providers/claudecode.ts";
import { providerStatus } from "./accounts.ts";
import { loadAllowed, loadAllowedSites, saveAllowed, saveAllowedSites } from "../config/allowed.ts";
import { loadSettings, saveUserSetting, type SettingKey } from "../config/settings.ts";
import type { Message } from "@agent-harness/core/types.ts";
import type { SettingRow, TuiHost } from "@agent-harness/tui/session/host.ts";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { show } from "../io/show.ts";
import { UsageError } from "../io/usage.ts";
import { ask, readLine } from "../io/input.ts";
import { cutShort, leave, leaving, onLeaving } from "../io/leaving.ts";
import { checkModelName, effortsFor, listModels } from "../providers/models.ts";
import { EFFORT_HELP } from "@agent-harness/tui/session/slash.ts";
import { compactLine, gateLine, unverifiedLine, withSession, type Session } from "../session/open.ts";
import { Keeper } from "../session/keep.ts";
import { listSessions, newSessionId, readSession, settleSession, type SessionHead } from "../session/store.ts";
import { INIT_PROMPT } from "./init.ts";
import { receiptMarkdown, receiptRows, receiptText } from "../proof/receipt.ts";
import { addNote } from "@agent-harness/tools/memory.ts";
import { memoryText } from "./memory.ts";
import { writeReplay } from "./proof.ts";

const HELP = `Type a message and press Enter. Commands:
  /model <provider>/<model>   Switch model and keep the conversation
  /effort <level>             Change how hard the model thinks
  /status                     Show the model, effort and safety in use
  /fix <what is wrong>        Fix a bug test-first: a test must fail before the change and pass after
  /undo, /redo                Put the folder back to before the agent's last step, or bring it back
  /memory                     Show what is remembered between sessions
  /remember <note>            Remember something about this project
  /words plain|technical      Everyday words for people who do not write code, or technical words
  /replay [file]              Save this session as one web page that plays it back
  /help                       Show this
  /exit                       Leave. The session is saved, and \`keyser -c\` continues it
The full interface, with lists and more commands, opens when keyser runs in a terminal without --plain.
`;

/** How a saved conversation stands, for a list of them. */
const standing = (s: SessionHead) => (s.working?.live ? " · being worked on in another window" : s.working ? " · cut off" : "");

async function pick(sessions: SessionHead[]): Promise<SessionHead | undefined> {
  if (!sessions.length) return undefined;
  if (process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY) {
    const id = await pickOne("Resume", "Continue which conversation?", sessions.slice(0, 100).map((s) => ({ value: s.id, label: s.title || "(untitled)", description: when(s.updated) + standing(s) })));
    return sessions.find((s) => s.id === id);
  }
  const shown = sessions.slice(0, 20);
  shown.forEach((s, i) => process.stderr.write(`${String(i + 1).padStart(3)}  ${when(s.updated)}  ${s.title}${standing(s)}\n`));
  const answer = await ask(`Session to resume [1-${shown.length}]: `);
  return answer ? shown[Number(answer) - 1] : undefined;
}

export function chat(args: string[], version = ""): Promise<number> {
  return withSession(args, (session) => (!session.plain && !session.quiet && process.stdin.isTTY && process.stdout.isTTY ? full(session, version) : plain(session)), pick, { checkpoints: true, interactive: true, memory: true });
}

/** The conversation as Markdown: what was said, and one line per tool the agent used. Tool output is left out. */
export function conversationMarkdown(title: string, model: string, messages: Message[]): string {
  const parts = [`# ${title}`, `Model: ${model}`];
  for (const m of messages) {
    if (m.role === "user") parts.push(`## You\n\n${m.text}`);
    else if (m.role === "assistant") {
      const used = m.toolCalls.map((c) => `- used \`${c.name}\`${typeof c.input.path === "string" ? ` on ${c.input.path}` : typeof c.input.command === "string" ? `: \`${c.input.command.split("\n")[0]}\`` : ""}`);
      if (m.text.trim() || used.length) parts.push(`## keyser\n\n${[m.text.trim(), used.join("\n")].filter(Boolean).join("\n\n")}`);
    }
  }
  return parts.join("\n\n") + "\n";
}

/** The rows of the settings screen: the value in force, and the choices where the screen itself changes it. */
function settingRows(session: Session): SettingRow[] {
  const saved = loadSettings(session.cwd).values;
  const onOff = (on: string, off: string) => [{ value: "on", description: on }, { value: "off", description: off }];
  return [
    { key: "model", label: "Model", value: session.model },
    { key: "effort", label: "Effort", value: session.effort ?? "this model has none" },
    { key: "approvals", label: "Asking", value: session.approvals },
    { key: "gate", label: "Finish check", value: saved.gate ?? "on", choices: onOff("the agent is sent back if it changed files and proved nothing", "the agent decides when it is done"), nextSession: true },
    { key: "web", label: "Web", value: saved.web ?? "on", choices: onOff("the agent may search the web and read pages", "the agent stays off the web"), nextSession: true },
    { key: "sandbox", label: "Sandbox", value: saved.sandbox ?? "auto", choices: [{ value: "auto", description: "confine commands where this system can" }, { value: "on", description: "refuse to run without a sandbox" }, { value: "off", description: "run commands unconfined" }], nextSession: true },
    { key: "animations", label: "Animations", value: saved.animations ?? "on", choices: onOff("the interface moves: spinner, light on the working line", "everything stays still"), nextSession: true },
    { key: "turns", label: "Turn limit", value: saved.turns ?? "off here, 1000 for unattended runs", choices: [{ value: "off", description: "no limit: one message runs until it is done or stuck" }, { value: "200", description: "stop a message after 200 model calls" }, { value: "500", description: "stop after 500" }, { value: "1000", description: "stop after 1000" }], nextSession: true },
    { key: "words", label: "Words", value: session.words, choices: [{ value: "technical", description: "short and exact, for people who write code" }, { value: "plain", description: "everyday words, each command explained before you say yes" }] },
    { key: "theme", label: "Theme", value: saved.theme ?? "terminal", choices: THEMES },
    { key: "diff", label: "Code changes", value: saved.diff ?? "auto", choices: [{ value: "auto", description: "old beside new when the window is wide enough" }, { value: "split", description: "always old beside new" }, { value: "inline", description: "always old above new" }] },
    { key: "panel", label: "Task panel", value: saved.panel ?? "auto", choices: [{ value: "auto", description: "files, plan and proof while the agent works, once there is something to show" }, { value: "on", description: "always while the agent works" }, { value: "off", description: "only the proof line" }] },
    { key: "lsp", label: "Code checks", value: saved.lsp ?? "ask", choices: onOff("language servers may start, for type errors after edits", "never start language servers"), nextSession: true },
  ];
}

/** The saved settings an app offers outside any conversation, each with its choices. How a terminal looks is left out. */
export function savedSettingRows(folder: string): { key: string; label: string; value: string; choices: { value: string; description: string }[] }[] {
  const saved = loadSettings(folder).values;
  const onOff = (on: string, off: string) => [{ value: "on", description: on }, { value: "off", description: off }];
  return [
    { key: "approvals", label: "When to ask", value: saved.approvals ?? "auto-edit", choices: [{ value: "ask", description: "Before every change and command" }, { value: "auto-edit", description: "Edit freely, ask before commands that nothing holds in" }, { value: "full-auto", description: "Never ask" }] },
    { key: "words", label: "Words", value: saved.words ?? "technical", choices: [{ value: "technical", description: "Short and exact, for people who write code" }, { value: "plain", description: "Everyday words, for people who do not write code" }] },
    { key: "gate", label: "Finish check", value: saved.gate ?? "on", choices: onOff("Send the agent back if it changed files and proved nothing", "Let the agent decide when it is done") },
    { key: "web", label: "Web", value: saved.web ?? "on", choices: onOff("The agent may search the web and read pages", "The agent stays off the web") },
    { key: "memory", label: "Memory", value: saved.memory ?? "on", choices: onOff("Keep notes between conversations", "Start fresh every time") },
    { key: "sandbox", label: "Sandbox", value: saved.sandbox ?? "auto", choices: [{ value: "auto", description: "Hold commands in where this system can" }, { value: "on", description: "Refuse to run without a sandbox" }, { value: "off", description: "Run commands unconfined" }] },
  ];
}

/** What changed in the folder, for /diff: git's summary when this is a repository. */
export function changes(cwd: string): string {
  // This git runs outside the sandbox, in a folder whose own git settings the agent, or whoever made the folder, can
  // write. Those settings can name programs for git to run (a file watcher, a diff or text converter), so they are off here.
  const git = (...args: string[]) => spawnSync("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=", ...args], { cwd, encoding: "utf8", timeout: 10_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  const state = git("status", "--short");
  if (state.status !== 0) return "This folder is not a git repository, so there is nothing to compare against.";
  return [state.stdout.trimEnd(), git("diff", "--no-ext-diff", "--no-textconv", "--stat").stdout.trimEnd()].filter(Boolean).join("\n\n");
}

function full(session: Session, version: string): Promise<number> {
  const host = hostFor(session, version);
  // The last conversation here may have stopped in the middle of work. One that another window is working on has not.
  const last = session.resumed ? undefined : host.sessions()[0];
  if (last?.working && !last.working.live) host.cutOff = last;
  // The terminal can be gone without a signal to say so, as when a connection drops.
  for (const end of ["end", "close", "error"]) process.stdin.once(end, () => void leave(129));
  return runTui({ ...host, onLeaving });
}

/** What an interface needs to know about the conversation it shows, beyond what the terminal does. */
export interface ConversationHost extends TuiHost {
  /** The id the conversation is saved under now. Going back to an earlier message starts a new one. */
  id: () => string;
  title: () => string;
  /** Everything the person typed in this conversation, in order. */
  said: () => string[];
  /** Notes something the person typed while the agent worked, which `save` is not told about. */
  heard: (text: string) => void;
}

/** Everything an interface can do with a session. The terminal and the desktop app are both built on this. */
export function hostFor(session: Session, version: string): ConversationHost {
  const kept = new Keeper(session);
  return {
    id: () => kept.id,
    title: () => kept.title,
    said: () => kept.said,
    heard: (text) => void kept.said.push(text),
    session,
    version,
    animations: loadSettings(session.cwd).values.animations !== "off",
    look: { theme: loadSettings(session.cwd).values.theme, diff: loadSettings(session.cwd).values.diff, panel: loadSettings(session.cwd).values.panel },
    ...(session.task ? { firstTask: session.task } : {}),
    ...(session.resumed ? { resumedTitle: session.resumed.title } : {}),
    initPrompt: INIT_PROMPT,
    gateLine,
    unverifiedLine,
    compactLine,
    ...(session.resumed?.working && !session.resumed.working.live ? { resumedCutOff: true } : {}),
    save: (text, working) => kept.save(text, working),
    newSession: async () => {
      const next = newSessionId();
      await session.start({ checkpointsFor: next });
      kept.turnTo(next);
    },
    sessions: () => listSessions(session.cwd).filter((s) => s.id !== kept.id),
    settle: (id) => settleSession(session.cwd, id || kept.id),
    resume: async (wanted) => {
      const saved = readSession(session.cwd, wanted);
      if (!saved) throw new Error("That conversation is no longer saved, or its file is damaged.");
      await session.start({ model: saved.model, messages: saved.messages, checkpointsFor: saved.id });
      kept.turnTo(saved.id, saved);
      return saved.title;
    },
    models: () => usableModels(session.model.split("/")[0]!),
    // The conversation moves to the new model, and file changes made so far can still be undone.
    setModel: (model) => session.start({ model, messages: session.agent.messages, checkpointsFor: kept.id }),
    // The conversation carries on with the new level, and later sessions start with it.
    setEffort: async (level) => {
      await session.start({ effort: level, messages: session.agent.messages, checkpointsFor: kept.id });
      saveUserSetting("effort", level ?? undefined);
    },
    settings: () => settingRows(session),
    saveSetting: (key, value) => saveUserSetting(key as SettingKey, value),
    status: async () => {
      const provider = session.model.split("/")[0]!;
      const entry = loadProviders()[provider];
      return [
        `keyser ${version}`,
        `model      ${session.model}`,
        `effort     ${session.effort ?? "this model has no effort setting"}`,
        `sign-in    ${provider === CLAUDE_CODE ? claudeCodeStatus().text : entry ? providerStatus(provider, entry).text : "unknown provider"}`,
        `folder     ${session.cwd}`,
        `asking     ${session.approvals}`,
        `safety     ${session.ownRules ?? session.sandboxNote}`,
        ...(session.private ? session.private.lines().map((line) => `private    ${line}`) : []),
        `check      ${session.check ?? (session.gateOn ? "on: changed files need something run after them" : "off")}`,
        `session    ${kept.id}`,
        `trace      ${session.traceDir}`,
      ];
    },
    exportTo: (path) => {
      const file = resolve(session.cwd, path || `keyser-conversation-${kept.id.slice(0, 8)}.md`);
      writeFileSync(file, conversationMarkdown(kept.title || "Conversation", session.model, session.agent.messages));
      return file;
    },
    diff: async () => changes(session.cwd),
    undo: session.undo,
    redo: session.redo,
    rewindPoints: session.rewindPoints,
    rewind: async (point) => {
      const back = session.rewind(point);
      if (back.conversation) {
        // The line that was left stays saved under its own id; what follows is a new conversation that shares its start.
        const next = newSessionId();
        session.moveHistory(kept.id, next);
        kept.id = next;
        kept.title = "";
      }
      return back;
    },
    historyNote: session.snapshotNote,
    budget: session.budget,
    setBudget: (usd, save) => {
      session.setBudget(usd);
      if (save) saveUserSetting("budget", usd === undefined ? undefined : String(usd));
    },
    ...(session.scope ? { scope: session.scope } : {}),
    failFirst: session.failFirst,
    receipt: () => {
      const receipt = session.receipt();
      return receipt && { proved: receipt.result !== "unverified", testFirst: receipt.result === "fail-first", rows: receiptRows(receipt, session.words === "plain"), markdown: receiptMarkdown(receipt) };
    },
    replay: (path) => writeReplay(session.traceDir, resolve(session.cwd, path || `replay-${kept.id.slice(0, 15)}.html`)),
    saveMode: (mode) => saveUserSetting("approvals", mode),
    allowed: loadAllowed,
    setAllowed: saveAllowed,
    allowedSites: loadAllowedSites,
    setAllowedSites: saveAllowedSites,
    mcpStatus: session.mcpStatus,
    skills: () => session.skillList,
    ...(session.private ? { private: session.private.lines } : {}),
    ...(session.memory ? { memory: () => memoryText(session.memory!), remember: (note: string, user: boolean) => addNote(session.memory![user ? "user" : "project"], user ? "user" : "project", note) } : {}),
  };
}

/**
 * Every model that can be used as things stand: the current provider's first, then each other provider that is signed
 * in or needs no key. A provider that is slow or will not answer is left out rather than holding the list up.
 */
export async function usableModels(current: string): Promise<{ id: string; note?: string }[]> {
  const providers = loadProviders();
  const ready = Object.entries(providers).filter(([id, entry]) => id === current || providerStatus(id, entry).ready);
  const lists = await Promise.all(ready.map(async ([id, entry]) => {
    try {
      return (await listModels(entry, resolveCredentials(id, entry), id === current ? 15_000 : 4_000)).map((m) => ({ id: `${id}/${m}` }));
    } catch {
      return [];
    }
  }));
  const claudeCode = current === CLAUDE_CODE || claudeCodeStatus().signedIn ? CLAUDE_CODE_CHOICES.map((c) => ({ id: `${CLAUDE_CODE}/${c.id}`, note: c.note })) : [];
  const all = [...lists.flat(), ...claudeCode];
  return [...all.filter((m) => m.id.startsWith(`${current}/`)), ...all.filter((m) => !m.id.startsWith(`${current}/`))];
}

/** `keyser model`: choose the default model from a list with the arrow keys, or name it. Saved for every later session. */
export async function model(args: string[]): Promise<number> {
  const current = loadSettings(process.cwd()).values.model;
  let chosen = args[0];
  if (!chosen) {
    if (!process.stdin.isTTY || !process.stderr.isTTY) {
      process.stdout.write(`${current ?? "No default model is set. Run keyser setup."}\n`);
      return 0;
    }
    const choices = await usableModels(current?.split("/")[0] ?? "");
    if (!choices.length) throw new UsageError("No provider is signed in yet. Run `keyser setup`, or name the model: keyser model <provider>/<model>.");
    chosen = await pickOne("Model", "Which model should be your default?", choices.map((c) => ({ value: c.id, label: c.id, description: c.id === current ? `current${c.note ? ` · ${c.note}` : ""}` : c.note ?? "" })));
    if (!chosen) return 1;
  }
  checkModelName(chosen);
  process.stderr.write(`Default model is now ${chosen}. Saved in ${saveUserSetting("model", chosen)}.\n`);
  // A level saved for the earlier model may not exist on this one.
  const kept = loadSettings(process.cwd()).values.effort;
  if (kept && !effortsFor(chosen).levels.includes(kept)) {
    saveUserSetting("effort", undefined);
    process.stderr.write(`Effort "${kept}" is not a level of ${chosen}, so it was cleared. Run \`keyser effort\` to choose one.\n`);
  }
  return 0;
}

/** `keyser effort`: choose the default effort level for the default model, from the levels that model accepts. */
export async function effort(args: string[]): Promise<number> {
  const current = loadSettings(process.cwd()).values;
  if (!current.model) throw new UsageError("No model is chosen yet. Run `keyser setup` first.");
  const { levels, default: usual } = effortsFor(current.model);
  let chosen = args[0];
  if (!chosen) {
    if (!process.stdin.isTTY || !process.stderr.isTTY) {
      process.stdout.write(`${current.effort ?? (levels.length ? `the model's default${usual ? ` (${usual})` : ""}` : `${current.model} has no effort setting`)}\n`);
      return 0;
    }
    if (!levels.length) throw new UsageError(`${current.model} has no effort setting.`);
    chosen = await pickOne("Effort", `How hard should ${current.model} think?`, [
      { value: "default", label: `the model's default${usual ? ` (${usual})` : ""}`, description: current.effort ? "" : "in use" },
      ...levels.map((l) => ({ value: l, label: l, description: [EFFORT_HELP[l], l === current.effort ? "in use" : ""].filter(Boolean).join(" · ") })),
    ]);
    if (!chosen) return 1;
  }
  if (chosen === "default") {
    process.stderr.write(`Effort is back to the model's default. Saved in ${saveUserSetting("effort", undefined)}.\n`);
    return 0;
  }
  if (!levels.includes(chosen)) throw new UsageError(levels.length ? `${current.model} does not take effort "${chosen}". It takes: ${levels.join(", ")}.` : `${current.model} has no effort setting.`);
  process.stderr.write(`Effort is now ${chosen} for ${current.model}. Saved in ${saveUserSetting("effort", chosen)}.\n`);
  return 0;
}

async function plain(session: Session): Promise<number> {
  const { cwd, resumed, quiet, err, endLine, withInstructions } = session;
  const kept = new Keeper(session);
  let task = "";
  let running: Promise<unknown> | undefined;
  let unsaved = "";
  /** Saves the conversation as it stands. The work goes on when that fails, and the person is told once. */
  const keep = (working: boolean) => {
    try {
      kept.save(task, working);
      if (unsaved) say("keyser: this conversation is being saved again.");
      unsaved = "";
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      if (!unsaved) {
        endLine();
        say(`keyser: this conversation is not being saved: ${why}. The work goes on, and saving is tried again as it does.`);
      }
      unsaved = why;
    }
  };
  const { onToolCall, onToolResult } = session.ui;
  session.ui.onToolCall = (name, input) => {
    onToolCall(name, input);
    keep(true);
  };
  session.ui.onToolResult = (result) => {
    onToolResult(result);
    keep(true);
  };
  err(`keyser · ${session.model}${session.effort ? ` · effort ${session.effort}` : ""} · ${session.sandboxNote}\n${cwd}\n`);
  if (resumed) err(`Continuing "${resumed.title}" (${resumed.messages.filter((m) => m.role === "user").length} messages so far).\n`);
  else err("Type /help for commands.\n");
  const last = resumed ?? listSessions(cwd)[0];
  if (last?.working && !last.working.live) err(resumed ? 'Its work was cut off in the middle. To carry on with it, type: continue\n' : `The last conversation here, "${last.title}", was cut off in the middle of its work. To carry on with it: keyser -c\n`);

  let first = !resumed;
  const send = (text: string) => {
    const work = async () => {
      task = text;
      // The agent is read from the session each time: /model and /effort replace it.
      const run = session.agent.run(first ? withInstructions(text) : text);
      keep(true);
      const result = await run;
      first = false;
      endLine();
      keep(cutShort());
      if (quiet && result.text) show(process.stdout, result.text.trimEnd() + "\n");
      if (result.error) show(process.stderr, `keyser: ${result.status}: ${result.error}\n`);
      if (result.unverified) process.stderr.write(`keyser: ${unverifiedLine(result.unverified)}\n`);
      const receipt = session.receipt();
      if (receipt) err(`\n${receiptText(receipt, session.words === "plain")}\n`);
      return result.status !== "aborted";
    };
    const done = work();
    running = done.catch(() => {});
    return done;
  };
  const ended = () => (unsaved ? `This conversation could not be saved: ${unsaved}.` : kept.title ? "This conversation is saved. To carry on with it: keyser -c" : undefined);
  onLeaving(async () => {
    await running;
    if (unsaved) keep(cutShort());
    return ended();
  });
  const say = (text: string) => process.stderr.write(text + "\n");
  /** The few commands that need no list. Each says what it did, or why it could not. */
  const command = async (line: string) => {
    const [name, arg = ""] = line.split(/\s+/, 2);
    try {
      if (name === "/help") process.stderr.write(HELP);
      else if (name === "/status") say(`model   ${session.model}\neffort  ${session.effort ?? "this model has no effort setting"}\nsafety  ${session.ownRules ?? session.sandboxNote}\nfolder  ${cwd}`);
      else if (name === "/model") {
        if (!arg.includes("/")) return say(`Now on ${session.model}. To switch: /model <provider>/<model>. \`keyser models\` lists them.`);
        await session.start({ model: arg, messages: session.agent.messages, checkpointsFor: kept.id });
        say(`Now using ${arg}.${session.effortNote ? ` ${session.effortNote}` : ""}`);
      } else if (name === "/effort") {
        const { levels } = session.efforts;
        if (!levels.length) return say(`${session.model} has no effort setting.`);
        if (!levels.includes(arg)) return say(`Effort is ${session.effort ?? "the model's default"}. ${session.model} takes: ${levels.join(", ")}. To change: /effort <level>`);
        await session.start({ effort: arg, messages: session.agent.messages, checkpointsFor: kept.id });
        say(`Effort is now ${arg}, for this session.`);
      } else if (name === "/undo" || name === "/redo") {
        const back = name === "/undo" ? session.undo() : session.redo();
        say(back ? `${name === "/undo" ? "Undid" : "Brought back"}: ${back.title}\n${back.lines.join("\n")}` : `Nothing to ${name === "/undo" ? "undo" : "bring back"}.${session.snapshotNote() ? ` ${session.snapshotNote()}` : ""}`);
      } else if (name === "/fix") {
        const what = line.slice(name.length).trim();
        if (!what) return say("Say what is wrong: /fix <the bug>");
        session.failFirst(true);
        try {
          await send(what);
        } finally {
          session.failFirst(false);
        }
      } else if (name === "/private") {
        say(session.private ? session.private.lines().join("\n") : "Private mode is off. Start with: keyser --private");
      } else if (name === "/memory" || name === "/remember") {
        if (!session.memory) return say("Memory is off here.");
        const note = line.slice(name.length).trim();
        if (name === "/memory" || !note) return say(memoryText(session.memory));
        const added = addNote(session.memory.project, "project", note);
        say(added.did === "known" ? "That is already remembered." : `Remembered about this project: ${added.note}`);
      } else if (name === "/words") {
        if (arg !== "plain" && arg !== "technical") return say(`Words are ${session.words}. To change: /words plain, or /words technical`);
        session.setWords(arg);
        say(arg === "plain" ? "Plain words from here on, for this session." : "Technical words from here on, for this session.");
      } else if (name === "/replay") {
        say(`Saved the replay to ${writeReplay(session.traceDir, resolve(cwd, arg || `replay-${kept.id.slice(0, 15)}.html`))}`);
      } else say(`Unknown command ${name}. Type /help.`);
    } catch (e) {
      say(`keyser: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // A signal stops the work and is already taking the program to its end, which says the last word.
  const over = () => new Promise<never>(() => {});
  if (session.task?.trim() && !(await send(session.task))) return leaving() ? over() : 130;
  for (;;) {
    process.stderr.write("\n› ");
    const raw = await readLine();
    if (raw === undefined) break;
    const line = raw.trim();
    if (line === "/exit" || line === "/quit") break;
    if (line.startsWith("/")) await command(line);
    else if (line && !(await send(line))) break;
  }
  if (leaving()) return over();
  if (unsaved) keep(false);
  if (unsaved) say(`\nkeyser: ${ended()}`);
  else if (kept.title) err("\nSaved. Continue with: keyser -c\n");
  return 0;
}
