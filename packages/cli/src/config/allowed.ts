// Commands the user chose to always allow without a question, as prefixes such as "git status". They live only in
// the user's own folder: a project cannot add to them.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homeDir } from "@agent-harness/core/providers/registry.ts";

type Env = Record<string, string | undefined>;

export const allowedFile = (env: Env = process.env) => join(homeDir(env), "allowed-commands.json");

export function loadAllowed(env: Env = process.env): string[] {
  const path = allowedFile(env);
  if (!existsSync(path)) return [];
  try {
    const data: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(data) ? data.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];
  } catch {
    // A damaged file means nothing is allowed, which is the safe reading.
    return [];
  }
}

export function saveAllowed(prefixes: string[], env: Env = process.env): void {
  const path = allowedFile(env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify([...new Set(prefixes)].sort(), null, 2) + "\n");
}
