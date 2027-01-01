// What went wrong, for whoever looks into it. Nobody has to read it: what the person should know is said in the window.
import { appendFileSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";

const MAX = 1024 * 1024;

export function log(what: string, e?: unknown) {
  const file = join(app.getPath("userData"), "log.txt");
  const why = e === undefined ? "" : `: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`;
  try {
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX) renameSync(file, `${file}.old`);
    appendFileSync(file, `${new Date().toISOString()} ${what}${why}\n`);
  } catch {
    // A full disk, most likely. There is nowhere left to say so.
  }
}

/**
 * Without this, a mistake anywhere in the app's own process puts a box full of code in front of the person. One thing
 * that went wrong is no reason to take away the chats that go on working.
 */
export function watchForFaults() {
  process.on("uncaughtException", (e) => log("fault", e));
  process.on("unhandledRejection", (e) => log("fault in the background", e));
  app.on("child-process-gone", (_, { type, name, reason, exitCode }) => reason !== "clean-exit" && log(`${name ?? type} stopped (${reason}, ${exitCode})`));
}
