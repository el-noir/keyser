// The move from the home folder names of earlier versions to ~/.keyser.
import { existsSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Renames ~/.ah (or the older ~/.agent-harness) to ~/.keyser once, so saved keys and sign-ins carry over. Returns a note for the user when it moved. */
export function moveOldHome(env: Record<string, string | undefined> = process.env, home = homedir()): string | undefined {
  if (env.KEYSER_HOME) return undefined;
  const to = join(home, ".keyser");
  const from = [".ah", ".agent-harness"].map((name) => join(home, name)).find((path) => existsSync(path));
  if (!from || existsSync(to)) return undefined;
  try {
    renameSync(from, to);
    return `keyser: moved your settings and keys from ${from} to ${to}.`;
  } catch (err) {
    return `keyser: could not move ${from} to ${to} (${err instanceof Error ? err.message : String(err)}). Move it by hand to keep your saved keys.`;
  }
}
