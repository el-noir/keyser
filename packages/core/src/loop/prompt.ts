// The system prompt. It is built once per session and never rewritten, so the provider's prompt cache always hits.
// Keep it small: every token here is paid on every model call.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Profile } from "../model/profile.ts";

const BASE = `You are a coding agent working in a terminal on the user's machine. You finish the task by using your tools, without asking for confirmation.

Working rules:
- Look before you change: read the relevant code and find how the project builds and tests.
- Make the smallest change that fully solves the task. Match the surrounding style.
- Verify your work by running it: the tests, the build, or the program itself. A change you have not run is not finished.
- If a command fails, read the error and fix the cause. Do not repeat the same failing call.
- Call independent read-only tools together in one turn.
- Never weaken, skip or delete a test to make it pass, unless the task asks for that.
- When the task is done, stop calling tools and reply with a short summary: what you changed, how you verified it, and anything left open. If you could not finish, say so plainly.`;

/** A date as the user's own calendar shows it, such as 2026-03-09. */
export const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** `place` is where the user reads the conversation, when that is not a terminal. */
export function buildSystemPrompt(profile: Profile, cwd: string, sandboxNote = "", now = new Date(), place = ""): string {
  // The date is the day the session started. Without it a model guesses the year from its training.
  const parts = [place ? BASE.replace("in a terminal", place) : BASE, `Working directory: ${cwd}\nPlatform: ${process.platform}\nToday's date: ${localDate(now)}`];
  if (sandboxNote) parts.push(sandboxNote);
  if (profile.promptAddendum) parts.push(profile.promptAddendum);
  return parts.join("\n\n");
}

const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"];
const MAX_INSTRUCTION_CHARS = 8000;

/** The folder that holds `.git`, looking upward from `cwd`. Without one, `cwd` itself. */
export function projectRoot(cwd: string): string {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return cwd;
  }
}

function instructionFile(dir: string, label: (name: string) => string): string {
  for (const name of INSTRUCTION_FILES) {
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8").trim();
    if (!text) continue;
    const body = text.length > MAX_INSTRUCTION_CHARS ? text.slice(0, MAX_INSTRUCTION_CHARS) + `\n[truncated; read ${label(name)} for the rest]` : text;
    return `<project-instructions file="${label(name)}">\n${body}\n</project-instructions>`;
  }
  return "";
}

/**
 * The user's own instructions (`home`, usually ~/.keyser), then one file per folder from the project root down to `cwd`, so the
 * nearest file is read last. They travel with the first user message, not the system prompt, so the cached prefix is the
 * same for every project.
 */
export function projectInstructions(cwd: string, home?: string): string {
  const dirs: string[] = [];
  const root = projectRoot(cwd);
  for (let dir = cwd; ; dir = dirname(dir)) {
    dirs.unshift(dir);
    if (dir === root || dirname(dir) === dir) break;
  }
  const parts = dirs.filter((dir) => dir !== home).map((dir) => instructionFile(dir, (name) => relative(cwd, join(dir, name)).replaceAll("\\", "/")));
  if (home) parts.unshift(instructionFile(home, (name) => `~/.keyser/${name}`));
  return parts.filter(Boolean).join("\n\n");
}
