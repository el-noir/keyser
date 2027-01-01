// Commands the user chose to always allow without a question, as prefixes such as "git status". They live only in
// the user's own folder: a project cannot add to them.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeWhole } from "@agent-harness/core/write.ts";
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
  writeWhole(path, JSON.stringify([...new Set(prefixes)].sort(), null, 2) + "\n");
}

/** Websites the user chose to let the agent read without a question, as host names such as "docs.python.org". */
export const allowedSitesFile = (env: Env = process.env) => join(homeDir(env), "allowed-sites.json");

function readList(path: string): string[] {
  if (!existsSync(path)) return [];
  try {
    const data: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(data) ? data.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];
  } catch {
    return [];
  }
}

export const loadAllowedSites = (env: Env = process.env): string[] => readList(allowedSitesFile(env));

export function saveAllowedSites(hosts: string[], env: Env = process.env): void {
  const path = allowedSitesFile(env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeWhole(path, JSON.stringify([...new Set(hosts.map((h) => h.toLowerCase()))].sort(), null, 2) + "\n");
}
