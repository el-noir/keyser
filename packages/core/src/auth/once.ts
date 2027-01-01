// What both sign-ins need to refresh a token that changes each time it is used.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeWhole } from "../write.ts";

/** Most time for one answer of a sign-in server. Shorter than a lock lives, so that one that hangs is never asked twice at once. */
export const SIGN_IN_MS = 20_000;
/** A lock older than this belongs to a program that died. */
const DEAD_MS = 30_000;

/** Replaces a file of keys that only its owner may read. */
export function writePrivate(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeWhole(path, JSON.stringify(data, null, 2) + "\n", 0o600);
}

/** Removes a lock, and puts it back where it turns out to be one that has to stay. */
function moveAway(lock: string, aside: string, goes: (aside: string) => boolean): void {
  try {
    renameSync(lock, aside);
    if (goes(aside)) rmSync(aside, { force: true });
    else renameSync(aside, lock);
  } catch {
    // Another program was faster.
  }
}

/** One refresh at a time across programs: two that use the same token are both signed out. */
export async function oneAtATime<T>(file: string, work: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  const until = Date.now() + DEAD_MS * 1.5;
  const mine = crypto.randomUUID();
  const age = (path: string) => Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
  for (;;) {
    try {
      writeFileSync(lock, mine, { flag: "wx" });
      break;
    } catch (e) {
      // Moved away first and looked at again: another program may have taken the dead one over in between.
      if (age(lock) > DEAD_MS) moveAway(lock, `${lock}.${mine}`, (old) => age(old) > DEAD_MS);
      else if (Date.now() > until) throw new Error(`Could not refresh the sign-in: ${lock} cannot be made (${(e as NodeJS.ErrnoException).code}).`);
      else await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    return await work();
  } finally {
    // After a long sleep of the computer the lock may be another program's by now.
    moveAway(lock, `${lock}.${mine}`, (old) => readFileSync(old, "utf8") === mine);
  }
}
