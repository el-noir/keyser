// Saved conversations, so a session can be continued later. One folder per project, one file per session.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import type { Message } from "@agent-harness/core/types.ts";

export interface SavedSession {
  id: string;
  cwd: string;
  model: string;
  /** ISO time of the last save. */
  updated: string;
  /** The first thing the user asked, shortened. */
  title: string;
  messages: Message[];
  /** What the person typed, in order. The conversation also holds notes keyser wrote for the model, and this tells them apart. */
  said?: string[];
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

export function saveSession(session: SavedSession, env: Env = process.env): void {
  const dir = sessionsDir(session.cwd, env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Written beside the file and renamed, so a crash never leaves half a session.
  const path = join(dir, `${session.id}.json`);
  writeFileSync(`${path}.tmp`, JSON.stringify(session), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

/** This project's sessions, newest first. Files that cannot be read are skipped. */
export function listSessions(cwd: string, env: Env = process.env): SavedSession[] {
  const dir = sessionsDir(cwd, env);
  if (!existsSync(dir)) return [];
  const sessions: SavedSession[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const session = JSON.parse(readFileSync(join(dir, name), "utf8")) as SavedSession;
      if (session.id && Array.isArray(session.messages)) sessions.push(session);
    } catch {
      // A damaged file is not worth stopping for.
    }
  }
  return sessions.sort((a, b) => b.updated.localeCompare(a.updated));
}

export function titleOf(firstMessage: string): string {
  const line = firstMessage.trim().split("\n")[0] ?? "";
  return line.length > 70 ? line.slice(0, 69) + "…" : line;
}
