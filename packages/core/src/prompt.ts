// The system prompt. It is built once per session and never rewritten, so the provider's prompt cache always hits.
// Keep it small: every token here is paid on every model call.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Profile } from "./profile.ts";

const BASE = `You are a coding agent working in a terminal on the user's machine. You finish the task by using your tools, without asking for confirmation.

Working rules:
- Look before you change: read the relevant code and find how the project builds and tests.
- Make the smallest change that fully solves the task. Match the surrounding style.
- Verify your work by running it: the tests, the build, or the program itself. A change you have not run is not finished.
- If a command fails, read the error and fix the cause. Do not repeat the same failing call.
- Call independent read-only tools together in one turn.
- Never weaken, skip or delete a test to make it pass, unless the task asks for that.
- When the task is done, stop calling tools and reply with a short summary: what you changed, how you verified it, and anything left open. If you could not finish, say so plainly.`;

export function buildSystemPrompt(profile: Profile, cwd: string, sandboxNote = ""): string {
  const parts = [BASE, `Working directory: ${cwd}\nPlatform: ${process.platform}`];
  if (sandboxNote) parts.push(sandboxNote);
  if (profile.promptAddendum) parts.push(profile.promptAddendum);
  return parts.join("\n\n");
}

const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"];
const MAX_INSTRUCTION_CHARS = 8000;

/** Project instructions travel with the first user message, not the system prompt, so the cached prefix is the same for every project. */
export function projectInstructions(cwd: string): string {
  for (const name of INSTRUCTION_FILES) {
    const path = join(cwd, name);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8").trim();
    if (!text) continue;
    const body = text.length > MAX_INSTRUCTION_CHARS ? text.slice(0, MAX_INSTRUCTION_CHARS) + `\n[truncated; read ${name} for the rest]` : text;
    return `<project-instructions file="${name}">\n${body}\n</project-instructions>`;
  }
  return "";
}
