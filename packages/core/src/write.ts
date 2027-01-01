// Writes a file so that it is the old one or the new one and never half of either, whatever happens in the middle, and
// so that another program reading it at that moment sees one of the two.
import { realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";

/** Moves a file over another. On Windows a virus scanner or a backup can hold the target for a moment, so this waits for it. */
export function moveOver(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      return renameSync(from, to);
    } catch (e) {
      if (process.platform !== "win32" || attempt >= 10 || (e as NodeJS.ErrnoException).code === "ENOENT") throw e;
      Bun.sleepSync(20);
    }
  }
}

/** Replaces a small file whole. Without a `mode` the file keeps the one it has. */
export function writeWhole(path: string, text: string, mode?: number): void {
  // People keep their settings elsewhere and link to them. The link stays a link.
  const real = statSync(path, { throwIfNoEntry: false }) ? realpathSync(path) : path;
  const tmp = `${real}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: mode ?? (statSync(real, { throwIfNoEntry: false })?.mode ?? 0o644) & 0o777 });
    moveOver(tmp, real);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
