// Saved conversations, so a session can be continued later. One folder per project. A conversation is up to three files:
//   <id>.json      the whole conversation as it was when the last message was finished
//   <id>.steps     what has happened since, one line a step, while a message is being worked on. One that is left
//                  over when no keyser is at work on it means the work was cut off
//   <id>.json.bak  the whole conversation as it was one save earlier, for when the first file is damaged
import { closeSync, copyFileSync, existsSync, fstatSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, uptime } from "node:os";
import { join } from "node:path";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import type { Message } from "@agent-harness/core/types.ts";

/** What a list of conversations shows. Read without the messages, which can be many megabytes. */
export interface SessionHead {
  id: string;
  cwd: string;
  model: string;
  /** ISO time of the last save. */
  updated: string;
  /** The first thing the user asked, shortened. */
  title: string;
  /** Set when a message was being worked on at the last save. */
  working?: Working;
}

export interface Working {
  /** ISO time the work began. */
  since: string;
  /** True while the keyser that does the work is still running. False means the work was cut off. */
  live: boolean;
}

export interface SavedSession extends Omit<SessionHead, "working"> {
  messages: Message[];
  /** What the person typed, in order. The conversation also holds notes keyser wrote for the model, and this tells them apart. */
  said?: string[];
}

export interface OpenedSession extends SavedSession {
  working?: Working;
  /** Set when the file was damaged and the copy from one save earlier was read instead: the time of that copy. */
  copyFrom?: string;
}

type Env = Record<string, string | undefined>;

/**
 * One folder can be written in several ways: through a link, with a short Windows name, with another case for the drive.
 * The terminal and the desktop app must find the same conversations whichever way it was opened.
 */
function spelled(cwd: string): string {
  try {
    return realpathSync.native(cwd);
  } catch {
    return cwd;
  }
}

/** The folder for one project's sessions. The path is flattened into one name, as the path itself would nest folders. */
export const sessionsDir = (cwd: string, env: Env = process.env) => join(homeDir(env), "sessions", spelled(cwd).replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "root");

export const newSessionId = (now = new Date()) => `${now.toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-")}-${Math.random().toString(36).slice(2, 6)}`;

const stepsFile = (path: string) => path.replace(/\.json$/, ".steps");
const backup = (path: string) => `${path}.bak`;

/** The first line of a steps file. The steps belong to the save with this `base` time and to no other. */
interface StepsStart {
  base: string;
  since: string;
  pid: number;
  host: string;
}

/** What this program last read or wrote of a conversation, so a save can tell what is new and whether someone else saved meanwhile. */
interface Known {
  file: string | undefined;
  /** The `updated` inside that file. */
  updated: string;
  steps: string | undefined;
  /** The steps file is this program's own. */
  ours: boolean;
  /** The `updated` a steps file names as its base. Empty when the file must be written whole next time. */
  base: string;
  messages: number;
  last: Message | undefined;
  said: number;
  title: string;
  model: string;
  /** The whole file could not be read, so it must not take the place of the good copy. */
  damaged: boolean;
}
const known = new Map<string, Known>();

/** Which version of a file this is. Another program's save changes it. */
function stamp(path: string): string | undefined {
  const s = statSync(path, { throwIfNoEntry: false });
  return s && `${s.ino}-${s.size}-${s.mtimeMs}`;
}

/** Writes and makes sure it is on the disk, so a power cut a moment later does not take it back. */
function put(path: string, text: string, flag: "w" | "wx" | "a"): void {
  const fd = openSync(path, flag, 0o600);
  try {
    writeFileSync(fd, text);
    try {
      fsyncSync(fd);
    } catch (e) {
      // Some file systems cannot promise it. What was written is still there for everything but a power cut.
      if (!["EINVAL", "ENOTSUP", "EPERM", "ENOSYS"].includes(String((e as NodeJS.ErrnoException).code))) throw e;
    }
  } finally {
    closeSync(fd);
  }
}

/** Moves a file over another. On Windows a virus scanner or a backup can hold the target for a moment, so this waits for it. */
function replace(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      return renameSync(from, to);
    } catch (e) {
      if (process.platform !== "win32" || attempt >= 10 || (e as NodeJS.ErrnoException).code === "ENOENT") throw e;
      Bun.sleepSync(20);
    }
  }
}

/** Whether the program that wrote these steps is still at it. A process number says nothing after a restart or on another computer. */
function live(start: StepsStart | undefined): boolean {
  if (!start || !(start.pid > 0) || start.pid === process.pid || start.host !== hostname()) return false;
  if (Date.parse(start.since) < Date.now() - uptime() * 1000 - 60_000) return false;
  try {
    process.kill(start.pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const lines = (messages: Message[], said: string[]) => [...said.map((text) => ({ said: text })), ...messages.map((m) => ({ m }))].map((line) => JSON.stringify(line) + "\n").join("");

/**
 * Saves a conversation. With `working`, a message is being worked on: then only what is new since the last save is
 * added to the steps file, so a long conversation costs no more per step than a short one. Without it the whole is
 * written, and the steps file goes.
 *
 * Returns "taken", with nothing written, when another keyser has saved the same conversation since this one last read
 * or wrote it, or is working on it right now. Saving would throw that work away, so the caller picks another id.
 */
export function saveSession(session: SavedSession, env: Env = process.env, opts: { working?: boolean } = {}): "saved" | "taken" {
  const dir = sessionsDir(session.cwd, env);
  const path = join(dir, `${session.id}.json`);
  const steps = stepsFile(path);
  const { id, cwd, model, updated, title, messages, said = [] } = session;
  const seen = known.get(path);
  const grew = Boolean(seen?.base) && seen!.messages <= messages.length && messages[seen!.messages - 1] === seen!.last && seen!.said <= said.length && seen!.title === title && seen!.model === model;
  if (opts.working && seen?.ours && grew && seen.messages === messages.length && seen.said === said.length) return "saved";

  const [fileNow, stepsNow] = [stamp(path), stamp(steps)];
  // A file that was only touched, as by a backup or a move to another disk, still holds the same save.
  if (fileNow && fileNow !== seen?.file && (!seen || readHead(path)?.updated !== seen.updated)) return "taken";
  if (stepsNow && (stepsNow !== seen?.steps || (!seen.ours && live(readStart(steps))))) return "taken";

  const begin = (base: string) => JSON.stringify({ base, since: new Date().toISOString(), pid: process.pid, host: hostname() } satisfies StepsStart) + "\n";
  const now: Known = { file: fileNow, updated: seen?.updated ?? "", steps: undefined, ours: false, base: updated, messages: messages.length, last: messages.at(-1), said: said.length, title, model, damaged: false };
  /** Writes to the steps file. False when another keyser began one a moment earlier. */
  const add = (base: string, text: string): boolean => {
    let held = "";
    try {
      put(steps, text, stamp(steps) ? "a" : "wx");
      held = base;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw e;
    } finally {
      // Half a line may be all that fitted on the disk. Then the base is unknown, and the next save writes the whole.
      known.set(path, { ...now, base: held, steps: stamp(steps), ours: true });
    }
    return true;
  };

  if (opts.working && grew && fileNow && (!stepsNow || seen!.ours)) {
    return add(seen!.base, (stepsNow ? "" : begin(seen!.base)) + lines(messages.slice(seen!.messages), said.slice(seen!.said))) ? "saved" : "taken";
  }

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Written beside the file and renamed, so a crash never leaves half a session. The title and the time come before
  // the messages, which is what lets a list be shown without reading them.
  const tmp = `${path}.tmp`;
  try {
    put(tmp, JSON.stringify({ id, cwd, model, updated, title, messages, said }), "w");
  } catch (e) {
    // On a full disk the half that fitted is in the way of everything else.
    rmSync(tmp, { force: true });
    throw e;
  }
  if (fileNow && !seen!.damaged) keepCopy(path);
  replace(tmp, path);
  now.file = stamp(path);
  now.updated = updated;
  known.set(path, now);
  // The steps are in the whole now.
  rmSync(steps, { force: true });
  if (opts.working) add(updated, begin(updated));
  return "saved";
}

/** Keeps the file as it is now under its second name. The first name stays in place the whole time. */
function keepCopy(path: string): void {
  try {
    rmSync(backup(path), { force: true });
    linkSync(path, backup(path));
  } catch {
    try {
      copyFileSync(path, backup(path));
    } catch {
      // A disk with no room for the copy still has room for the conversation itself.
    }
  }
}

function readPart(path: string, length: number, fromEnd = false): { text: string; whole: boolean } {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const part = Buffer.alloc(Math.min(length, size));
    readSync(fd, part, 0, part.length, fromEnd ? size - part.length : 0);
    return { text: part.toString("utf8"), whole: part.length === size };
  } finally {
    closeSync(fd);
  }
}

/** The whole conversation from one file, or undefined when the file is missing or damaged. */
function parse(path: string): SavedSession | undefined {
  try {
    const session = JSON.parse(readFileSync(path, "utf8")) as SavedSession;
    const sound = typeof session.id === "string" && Array.isArray(session.messages) && session.messages.every((m) => m?.role === "user" || (m?.role === "assistant" && Array.isArray(m.toolCalls)) || (m?.role === "tool" && Array.isArray(m.results)));
    return sound ? session : undefined;
  } catch {
    return undefined;
  }
}

/** What comes before the messages in a session file. Reads the start of the file, and its end to see that it is all there. */
function readHead(path: string): SessionHead | undefined {
  try {
    const start = readPart(path, 8192);
    // Inside a text every quote has a backslash before it, so this can only be the field itself.
    const at = start.text.indexOf(',"messages":[');
    // Not in this order: written by hand or by another program. Then it is read whole.
    const head = at < 0 ? parse(path) : (JSON.parse(`${start.text.slice(0, at)}}`) as SessionHead);
    if (!head || typeof head.id !== "string" || !(start.whole ? start.text : readPart(path, 64, true).text).trimEnd().endsWith("}")) return undefined;
    return { id: head.id, cwd: String(head.cwd ?? ""), model: String(head.model ?? ""), title: String(head.title ?? ""), updated: typeof head.updated === "string" ? head.updated : new Date(statSync(path).mtimeMs).toISOString() };
  } catch {
    return undefined;
  }
}

function readStart(steps: string): StepsStart | undefined {
  try {
    return JSON.parse(readPart(steps, 1024).text.split("\n")[0]!) as StepsStart;
  } catch {
    return undefined;
  }
}

/** This project's conversations, newest first, and the files that cannot be read and have no good copy beside them. */
export function scanSessions(cwd: string, env: Env = process.env): { sessions: SessionHead[]; damaged: string[] } {
  const dir = sessionsDir(cwd, env);
  const sessions: SessionHead[] = [];
  const damaged: string[] = [];
  const names = new Set(existsSync(dir) ? readdirSync(dir) : []);
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const path = join(dir, name);
    const head = readHead(path) ?? (names.has(`${name}.bak`) ? readHead(backup(path)) : undefined);
    if (!head) {
      damaged.push(path);
      continue;
    }
    // The name of the file is the id, also for a copy someone made of it under another name.
    head.id = name.slice(0, -".json".length);
    const start = names.has(`${head.id}.steps`) ? readStart(stepsFile(path)) : undefined;
    if (start?.base === head.updated) {
      head.working = { since: start.since, live: live(start) };
      head.updated = new Date(statSync(stepsFile(path)).mtimeMs).toISOString();
    }
    sessions.push(head);
  }
  return { sessions: sessions.sort((a, b) => b.updated.localeCompare(a.updated)), damaged };
}

export const listSessions = (cwd: string, env: Env = process.env): SessionHead[] => scanSessions(cwd, env).sessions;

const NO_RESULT = "keyser was stopped before this call finished, so its result is not known. It may have done all, some or none of its work: look before you run it again.";

/** Gives every tool call a result. Providers refuse a conversation in which one has none. Returns true when one was missing. */
export function answerOpenCalls(messages: Message[]): boolean {
  let missing = false;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role !== "assistant" || !m.toolCalls.length) continue;
    const next = messages[i + 1];
    const results = next?.role === "tool" ? next.results : [];
    const open = m.toolCalls.filter((c) => !results.some((r) => r.id === c.id));
    if (!open.length) continue;
    missing = true;
    const all = [...results, ...open.map((c) => ({ id: c.id, name: c.name, output: NO_RESULT, isError: true }))];
    messages.splice(i + 1, next?.role === "tool" ? 1 : 0, { role: "tool", results: all });
  }
  return missing;
}

/**
 * Adds the steps to the conversation they belong to. The last line may have been cut off as it was written.
 * Returns what was typed while the agent worked and had not reached it yet.
 */
function addSteps(session: SavedSession, text: string): string[] {
  let waiting: string[] = [];
  for (const line of text.split("\n").slice(1)) {
    if (!line) continue;
    let step: { m?: Message; said?: string };
    try {
      step = JSON.parse(line) as typeof step;
    } catch {
      break;
    }
    if (typeof step.said === "string") {
      (session.said ??= []).push(step.said);
      waiting.push(step.said);
    } else if (step.m) {
      const m = step.m;
      session.messages.push(m);
      // It arrives as a message, often with notes in front, or as the reason a call was declined.
      waiting = waiting.filter((typed) => !(m.role === "user" ? m.text.endsWith(typed) : m.role === "tool" && m.results.some((r) => r.output.includes(typed))));
    }
  }
  return waiting;
}

/** One conversation with everything in it, ready to carry on. Undefined when it is not there or cannot be read. */
export function readSession(cwd: string, id: string, env: Env = process.env): OpenedSession | undefined {
  const path = join(sessionsDir(cwd, env), `${id}.json`);
  const steps = stepsFile(path);
  // Looked at before reading: a save by another program in between then counts as one not seen.
  const [file, stepsNow] = [stamp(path), stamp(steps)];
  const own = parse(path);
  const session: OpenedSession | undefined = own ?? (file ? parse(backup(path)) : undefined);
  if (!session) return undefined;
  session.id = id;
  session.title = String(session.title ?? "");
  const base = String(session.updated ?? "");
  if (!own) session.copyFrom = base;
  let waiting: string[] = [];
  const start = stepsNow ? readStart(steps) : undefined;
  if (start?.base === base) {
    waiting = addSteps(session, readFileSync(steps, "utf8"));
    session.working = { since: start.since, live: live(start) };
    session.updated = new Date(statSync(steps).mtimeMs).toISOString();
  }
  const changed = answerOpenCalls(session.messages);
  for (const typed of waiting) session.messages.push({ role: "user", text: typed });
  // Only a conversation that is in memory just as it is in the file can be added to. Any other is written whole first.
  const same = own && !stepsNow && !changed && session.said !== undefined;
  known.set(path, { file, updated: base, steps: stepsNow, ours: false, base: same ? base : "", messages: session.messages.length, last: session.messages.at(-1), said: session.said?.length ?? 0, title: session.title, model: session.model, damaged: !own });
  return session;
}

/** The person let cut-off work go: everything it came to is kept, and it is not offered again. */
export function settleSession(cwd: string, id: string, env: Env = process.env): void {
  const session = readSession(cwd, id, env);
  if (session?.working && !session.working.live) saveSession(session, env);
}

export function titleOf(firstMessage: string): string {
  const line = firstMessage.trim().split("\n")[0] ?? "";
  return line.length > 70 ? line.slice(0, 69) + "…" : line;
}
