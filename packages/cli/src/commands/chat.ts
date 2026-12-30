// The interactive session: `ah`, `ah "first message"`, `ah -c` to continue the last one here, `ah -r` to pick one.
// In a terminal it opens the full interface; with --plain, or when input or output is piped, it reads line by line.
import { spawnSync } from "node:child_process";
import { loadProviders, resolveCredentials } from "@agent-harness/core/providers/registry.ts";
import { runTui } from "@agent-harness/tui/app.ts";
import { pickOne } from "@agent-harness/tui/prompt.ts";
import { CLAUDE_CODE, CLAUDE_CODE_MODELS } from "../claudecode.ts";
import { loadAllowed, saveAllowed } from "../config/allowed.ts";
import { saveUserSetting } from "../config/settings.ts";
import { ask, readLine } from "../input.ts";
import { listModels } from "../models.ts";
import { gateLine, unverifiedLine, withSession, type Session } from "../session/open.ts";
import { listSessions, newSessionId, saveSession, titleOf, type SavedSession } from "../session/store.ts";
import { INIT_PROMPT } from "./init.ts";

const HELP = `Type a message and press Enter. Commands:
  /help   Show this
  /exit   Leave. The session is saved, and \`ah -c\` continues it
`;

async function pick(sessions: SavedSession[]): Promise<SavedSession | undefined> {
  if (!sessions.length) return undefined;
  if (process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY) {
    const id = await pickOne("Resume", "Continue which conversation?", sessions.slice(0, 100).map((s) => ({ value: s.id, label: s.title || "(untitled)", description: s.updated.slice(0, 16).replace("T", " ") })));
    return sessions.find((s) => s.id === id);
  }
  const shown = sessions.slice(0, 20);
  shown.forEach((s, i) => process.stderr.write(`${String(i + 1).padStart(3)}  ${s.updated.slice(0, 16).replace("T", " ")}  ${s.title}\n`));
  const answer = await ask(`Session to resume [1-${shown.length}]: `);
  return answer ? shown[Number(answer) - 1] : undefined;
}

export function chat(args: string[], version = ""): Promise<number> {
  return withSession(args, (session) => (!session.plain && !session.quiet && process.stdin.isTTY && process.stdout.isTTY ? full(session, version) : plain(session)), pick, { checkpoints: true });
}

/** What changed in the folder, for /diff: git's summary when this is a repository. */
function changes(cwd: string): string {
  const git = (...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8", timeout: 10_000 });
  const state = git("status", "--short");
  if (state.status !== 0) return "This folder is not a git repository, so there is nothing to compare against.";
  return [state.stdout.trimEnd(), git("diff", "--stat").stdout.trimEnd()].filter(Boolean).join("\n\n");
}

function full(session: Session, version: string): Promise<number> {
  let id = session.id;
  let title = session.resumed?.title ?? "";
  return runTui({
    session,
    version,
    ...(session.task ? { firstTask: session.task } : {}),
    ...(session.resumed ? { resumedTitle: session.resumed.title } : {}),
    initPrompt: INIT_PROMPT,
    gateLine,
    unverifiedLine,
    save: (text) => {
      title ||= titleOf(text === INIT_PROMPT ? "Write AGENTS.md" : text);
      saveSession({ id, cwd: session.cwd, model: session.model, updated: new Date().toISOString(), title, messages: session.agent.messages });
    },
    newSession: async () => {
      const next = newSessionId();
      await session.start({ checkpointsFor: next });
      id = next;
      title = "";
    },
    sessions: () => listSessions(session.cwd).filter((s) => s.id !== id),
    resume: async (wanted) => {
      const saved = listSessions(session.cwd).find((s) => s.id === wanted);
      if (!saved) throw new Error("That conversation is no longer saved.");
      await session.start({ model: saved.model, messages: saved.messages, checkpointsFor: saved.id });
      id = saved.id;
      title = saved.title;
      return saved.title;
    },
    models: async () => {
      const provider = session.model.split("/")[0]!;
      if (provider === CLAUDE_CODE) return CLAUDE_CODE_MODELS.map((m) => `${CLAUDE_CODE}/${m}`);
      const entry = loadProviders()[provider];
      if (!entry) return [];
      return (await listModels(entry, resolveCredentials(provider, entry))).map((m) => `${provider}/${m}`);
    },
    // The conversation moves to the new model, and file changes made so far can still be undone.
    setModel: (model) => session.start({ model, messages: session.agent.messages, checkpointsFor: id }),
    diff: async () => changes(session.cwd),
    saveMode: (mode) => saveUserSetting("approvals", mode),
    allowed: loadAllowed,
    setAllowed: saveAllowed,
  });
}

async function plain({ agent, id, model, cwd, task, resumed, sandboxNote, quiet, err, endLine, withInstructions }: Session): Promise<number> {
  let title = resumed?.title ?? "";
  err(`ah · ${model} · ${sandboxNote}\n${cwd}\n`);
  if (resumed) err(`Continuing "${resumed.title}" (${resumed.messages.filter((m) => m.role === "user").length} messages so far).\n`);
  else err("Type /help for commands.\n");

  let first = !resumed;
  const send = async (text: string): Promise<boolean> => {
    title ||= titleOf(text);
    const result = await agent.run(first ? withInstructions(text) : text);
    first = false;
    endLine();
    saveSession({ id, cwd, model, updated: new Date().toISOString(), title, messages: agent.messages });
    if (quiet && result.text) process.stdout.write(result.text.trimEnd() + "\n");
    if (result.error) process.stderr.write(`ah: ${result.status}: ${result.error}\n`);
    if (result.unverified) process.stderr.write(`ah: ${unverifiedLine(result.unverified)}\n`);
    return result.status !== "aborted";
  };

  if (task?.trim() && !(await send(task))) return 130;
  for (;;) {
    process.stderr.write("\n› ");
    const raw = await readLine();
    if (raw === undefined) break;
    const line = raw.trim();
    if (line === "/exit" || line === "/quit") break;
    if (line === "/help") process.stderr.write(HELP);
    else if (line.startsWith("/")) process.stderr.write(`Unknown command ${line.split(" ")[0]}. Type /help.\n`);
    else if (line && !(await send(line))) break;
  }
  if (title) err("\nSaved. Continue with: ah -c\n");
  return 0;
}
