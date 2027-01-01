// Settings and keys that cannot be read: the computer went off while they were written, or an edit by hand went wrong.
// The terminal names the file and the mistake in it. An app is used by people who never open such a file, so there the
// damaged one is put aside, where it can still be looked at, and a fresh one takes its place.
import { readFileSync, renameSync } from "node:fs";
import { basename, join } from "node:path";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import { systemTrouble } from "@agent-harness/protocol/words.ts";
import { userSettingsFile } from "../config/settings.ts";

export const keysFile = () => join(homeDir(), "auth.json");

/** There, but not the list of names and values it should be. */
export function damaged(path: string): boolean {
  try {
    const found = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return typeof found !== "object" || found === null || Array.isArray(found);
  } catch (e) {
    // A file that is not there, or may not be read, is not damaged.
    return e instanceof SyntaxError;
  }
}

/** Gives a damaged file another name, and says whether it did. */
export function putAside(path: string): boolean {
  if (!damaged(path)) return false;
  renameSync(path, `${path}.damaged`);
  return true;
}

/**
 * What the person is told about damaged files. Keys that cannot be read are of no use to anyone, so their file is put
 * aside at once. Settings wait until the person chooses a model again: they may have kept commands in the sandbox or
 * off the network, and that must not be dropped without a word.
 */
export function trouble(): string {
  const keys = keysFile();
  const settings = userSettingsFile();
  return [
    putAside(keys) ? `The file with your saved keys was damaged, so they have to be given again. It is kept as ${basename(keys)}.damaged.` : "",
    damaged(settings) ? `Your settings file is damaged and cannot be read. Choose a model to start a new one. The other settings are then as they were in the beginning, and the damaged file is kept as ${settings}.damaged.` : "",
  ].filter(Boolean).join(" ");
}

/** What went wrong in a chat or a request, for people who do not read such messages: damaged files, and disks that refuse. */
export function plainly(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  const [, path] = /^(.+) is not valid JSON: /s.exec(message) ?? /^(.+) must hold a JSON object\.$/s.exec(message) ?? [];
  if (!path) return systemTrouble(e) ?? message;
  return path === userSettingsFile() ? "Your settings file is damaged and cannot be read. Choose a model to start a new one." : `The file ${path} is damaged and cannot be read. Correct it or remove it, then try again.`;
}
