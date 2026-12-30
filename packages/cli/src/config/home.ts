// The move from the old home folder name to ~/.ah.
import { existsSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Renames ~/.agent-harness to ~/.ah once, so saved keys and sign-ins carry over. Returns a note for the user when it moved. */
export function moveOldHome(env: Record<string, string | undefined> = process.env, home = homedir()): string | undefined {
  if (env.AH_HOME) return undefined;
  const from = join(home, ".agent-harness");
  const to = join(home, ".ah");
  if (!existsSync(from) || existsSync(to)) return undefined;
  try {
    renameSync(from, to);
    return `ah: moved your settings and keys from ${from} to ${to}.`;
  } catch (err) {
    return `ah: could not move ${from} to ${to} (${err instanceof Error ? err.message : String(err)}). Move it by hand to keep your saved keys.`;
  }
}
