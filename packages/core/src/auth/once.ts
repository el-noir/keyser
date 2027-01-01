// What both sign-ins need to refresh a token that changes each time it is used.
import { closeSync, mkdirSync, openSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";

/** Most time for one answer of a sign-in server. Shorter than a lock lives, so that one that hangs is never asked twice at once. */
export const SIGN_IN_MS = 20_000;
/** A lock older than this belongs to a program that died. */
const DEAD_MS = 30_000;

/** One refresh at a time across programs: two that use the same token are both signed out. */
export async function oneAtATime<T>(file: string, work: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  const until = Date.now() + DEAD_MS * 1.5;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (e) {
      // Gone again between the two looks: then it is free now.
      const made = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
      if (made !== undefined && Date.now() - made > DEAD_MS) rmSync(lock, { force: true });
      else if (Date.now() > until) throw new Error(`Could not refresh the sign-in: ${lock} cannot be made (${(e as NodeJS.ErrnoException).code}).`);
      else await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    return await work();
  } finally {
    rmSync(lock, { force: true });
  }
}
