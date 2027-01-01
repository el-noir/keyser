// Which MCP servers a session connects to. The user's own list is ~/.keyser/mcp.json. A project may bring its own in
// .keyser/mcp.json, but starting a server means running a program, so a project's list is used only after the user
// has looked at it and said yes with `keyser mcp trust`, and again whenever the file changes.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { writeWhole } from "@agent-harness/core/write.ts";
import { projectRoot } from "@agent-harness/core/loop/prompt.ts";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import type { McpServer } from "@agent-harness/mcp/client.ts";

type Env = Record<string, string | undefined>;

export const userMcpFile = (env: Env = process.env) => join(homeDir(env), "mcp.json");
export const projectMcpFile = (cwd: string) => join(projectRoot(cwd), ".keyser", "mcp.json");
const trustFile = (env: Env) => join(homeDir(env), "trusted-mcp.json");

const strings = (value: unknown): Record<string, string> | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) if (typeof v === "string") out[k] = v;
  return out;
};

/** Reads one file. The shape is the one other agents use: `{ "mcpServers": { name: { command, args, env } | { url, headers } } }`. */
export function readMcpFile(path: string): { servers: Record<string, McpServer>; problem?: string } {
  if (!existsSync(path)) return { servers: {} };
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return { servers: {}, problem: `${path} is not valid JSON (${err instanceof Error ? err.message : String(err)}), so its servers are not used.` };
  }
  const listed = (data as { mcpServers?: unknown } | null)?.mcpServers;
  const servers: Record<string, McpServer> = {};
  const skipped: string[] = [];
  for (const [name, raw] of Object.entries(typeof listed === "object" && listed !== null ? listed : {})) {
    const entry = raw as Record<string, unknown>;
    const env = strings(entry?.env);
    const headers = strings(entry?.headers);
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(name) || name.includes("__")) skipped.push(name);
    else if (typeof entry?.url === "string" && /^https?:\/\//.test(entry.url)) servers[name] = { url: entry.url, ...(headers ? { headers } : {}) };
    else if (typeof entry?.command === "string" && entry.command.trim()) servers[name] = { command: entry.command, args: Array.isArray(entry.args) ? entry.args.map(String) : [], ...(env ? { env } : {}) };
    else skipped.push(name);
  }
  return { servers, ...(skipped.length ? { problem: `${path}: skipped ${skipped.join(", ")}. An entry needs a "command" or an http "url", and a name of letters, digits and dashes.` } : {}) };
}

export function writeMcpFile(path: string, servers: Record<string, McpServer>): void {
  mkdirSync(dirname(path), { recursive: true });
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    // A new file, or one that could not be read: start clean.
  }
  writeWhole(path, JSON.stringify({ ...data, mcpServers: servers }, null, 2) + "\n");
}

const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

function trusted(env: Env): Record<string, string> {
  try {
    return strings(JSON.parse(readFileSync(trustFile(env), "utf8"))) ?? {};
  } catch {
    return {};
  }
}

export function isTrusted(path: string, env: Env = process.env): boolean {
  return existsSync(path) && trusted(env)[resolve(path)] === digest(path);
}

export function trust(path: string, env: Env = process.env): void {
  const file = trustFile(env);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeWhole(file, JSON.stringify({ ...trusted(env), [resolve(path)]: digest(path) }, null, 2) + "\n");
}

export interface McpConfig {
  servers: Record<string, McpServer>;
  /** Where each server came from, for `keyser mcp list`. */
  from: Record<string, string>;
  /** The project's file when it has servers the user has not approved yet. */
  untrusted?: string;
  notes: string[];
}

export function loadMcpConfig(cwd: string, env: Env = process.env): McpConfig {
  const notes: string[] = [];
  const servers: Record<string, McpServer> = {};
  const from: Record<string, string> = {};
  let untrusted: string | undefined;
  const projectFile = projectMcpFile(cwd);
  const project = readMcpFile(projectFile);
  if (project.problem) notes.push(project.problem);
  if (Object.keys(project.servers).length) {
    if (isTrusted(projectFile, env)) {
      for (const [name, server] of Object.entries(project.servers)) {
        servers[name] = server;
        from[name] = projectFile;
      }
    } else {
      untrusted = projectFile;
      notes.push(`This project lists MCP servers in ${projectFile} (${Object.keys(project.servers).join(", ")}). They start programs on your computer, so they are off until you read the file and run: keyser mcp trust`);
    }
  }
  // The user's own entries come last, so a project cannot replace a server the user set up under the same name.
  const userFile = userMcpFile(env);
  const user = readMcpFile(userFile);
  if (user.problem) notes.push(user.problem);
  for (const [name, server] of Object.entries(user.servers)) {
    servers[name] = server;
    from[name] = userFile;
  }
  return { servers, from, ...(untrusted ? { untrusted } : {}), notes };
}

/** Where skills are looked for, later folders winning: other agents' folders first, then keyser's own, the project's last. */
export function skillDirs(cwd: string, env: Env = process.env, home: string = env.HOME ?? env.USERPROFILE ?? ""): string[] {
  const root = projectRoot(cwd);
  return [...(home ? [join(home, ".claude", "skills")] : []), join(homeDir(env), "skills"), join(root, ".claude", "skills"), join(root, ".keyser", "skills")];
}

/** Projects where the user agreed to language servers starting without a sandbox around them. */
const lspTrustFile = (env: Env) => join(homeDir(env), "trusted-lsp.json");

export function lspTrusted(cwd: string, env: Env = process.env): boolean {
  try {
    const data: unknown = JSON.parse(readFileSync(lspTrustFile(env), "utf8"));
    return Array.isArray(data) && data.includes(resolve(projectRoot(cwd)));
  } catch {
    return false;
  }
}

export function trustLsp(cwd: string, env: Env = process.env): void {
  const file = lspTrustFile(env);
  let list: string[] = [];
  try {
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (Array.isArray(data)) list = data.filter((x): x is string => typeof x === "string");
  } catch {
    // No list yet.
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeWhole(file, JSON.stringify([...new Set([...list, resolve(projectRoot(cwd))])].sort(), null, 2) + "\n");
}
