// Small files that must survive whatever happens while they are written. Used for the app's own settings and for what
// was open in each project.
import { closeSync, copyFileSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Written beside the file, put on the disk, and only then given its name. The version before it is kept as a spare. */
export function writeKept(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  const next = `${path}.new`;
  const fd = openSync(next, "w");
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    rmSync(`${path}.old`, { force: true });
    try {
      linkSync(path, `${path}.old`);
    } catch {
      copyFileSync(path, `${path}.old`);
    }
  } catch {
    // The first version, or a disk with no room for two.
  }
  for (let tries = 0; ; tries++) {
    try {
      return renameSync(next, path);
    } catch (e) {
      // On Windows a virus scanner can hold a file for a moment after it was written.
      if (process.platform !== "win32" || tries >= 10) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

/** What the file holds, or what it held one version earlier when it is damaged. Undefined when neither can be read. */
export function readKept(path: string): unknown {
  for (const file of [path, `${path}.old`]) {
    try {
      const found = JSON.parse(readFileSync(file, "utf8")) as unknown;
      if (typeof found === "object" && found !== null) return found;
    } catch {
      // Not there, or damaged.
    }
  }
  return undefined;
}
