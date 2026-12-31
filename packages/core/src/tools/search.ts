// search: file contents by regex, or file names by glob. Uses ripgrep when installed, and a built-in scan otherwise,
// so it needs no Unix tools and works the same on Windows.
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { execArgv } from "./bash.ts";
import { abs } from "./files.ts";
import { ToolError, type Tool } from "./types.ts";

const MAX_RESULTS = 200;
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "__pycache__", "target", "dist"]);
const MAX_SCAN_BYTES = 2 * 1024 * 1024;

export interface SearchInput {
  pattern?: string;
  /** Absolute path of the file or directory to search. */
  path: string;
  glob?: string;
  mode: "content" | "files";
}

const slashes = (p: string) => (sep === "/" ? p : p.replaceAll(sep, "/"));

let hasRg: Promise<boolean> | undefined;
function ripgrepAvailable(cwd: string): Promise<boolean> {
  hasRg ??= execArgv(["rg", "--version"], { cwd, timeoutMs: 5000, cap: 1000 }).then((r) => r.exitCode === 0, () => false);
  return hasRg;
}

/** The ripgrep command line. No shell is involved, so nothing needs quoting. */
export function ripgrepArgv(input: SearchInput): string[] {
  const common = ["--hidden", "-g", "!.git", "--path-separator", "/", ...(input.glob ? ["-g", input.glob] : [])];
  if (input.mode === "files") return ["rg", "--files", ...common, "--", input.path];
  return ["rg", "-n", "--no-heading", "--max-columns", "300", "--max-columns-preview", ...common, "-e", input.pattern ?? "", "--", input.path];
}

/** Files that are never text, so the scan does not open them. Opening a file is the slow part on Windows. */
const BINARY = /\.(png|jpe?g|gif|webp|ico|bmp|pdf|zip|gz|tgz|7z|rar|exe|dll|so|dylib|bin|woff2?|ttf|otf|eot|mp[34]|mov|avi|wasm|class|jar|pyc|o|a|lib|node|db|sqlite)$/i;
/** Files opened at once. */
const TOGETHER = 32;
const MAX_LISTED = 200_000;

/** The files under a folder as git sees them: tracked or new, and nothing the project ignores. Undefined outside a git project. */
async function gitFiles(dir: string, signal?: AbortSignal): Promise<string[] | undefined> {
  const cap = 16 * 1024 * 1024;
  const r = await execArgv(["git", "-c", "core.quotepath=false", "ls-files", "-co", "--exclude-standard", "-z"], { cwd: dir, timeoutMs: 20_000, cap, signal }).catch(() => undefined);
  // A list too long to keep whole is not used: half a list would hide matches.
  if (!r || r.exitCode !== 0 || r.output.length >= cap) return undefined;
  const listed = r.output.split("\0").filter((rel) => rel && !rel.split("/").some((part) => SKIP_DIRS.has(part)));
  // Nothing listed can mean a rule far above this folder ignores all of it, and that must not hide the files.
  if (listed.length === 0) return undefined;
  const files: string[] = [];
  // A folder with a git project of its own is listed as one name ending in a slash. Its files are found by walking it.
  for (const rel of listed) rel.endsWith("/") ? files.push(...(await walkFiles(join(dir, rel), signal))) : files.push(join(dir, rel));
  return files;
}

/** Every file under a folder, for a project git does not know. */
async function walkFiles(dir: string, signal?: AbortSignal): Promise<string[]> {
  const files: string[] = [];
  const walk = async (at: string): Promise<void> => {
    if (files.length > MAX_LISTED || signal?.aborted) return;
    const entries = await readdir(at, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isFile()) files.push(join(at, entry.name));
      else if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) await walk(join(at, entry.name));
    }
  };
  await walk(dir);
  return files;
}

/**
 * The built-in scan: the same answers as ripgrep for ordinary patterns. In a git project it reads the files git
 * lists, so ignored folders such as build output are left alone; elsewhere it walks the folder.
 */
export async function scan(input: SearchInput, signal?: AbortSignal): Promise<string[]> {
  let regex: RegExp | undefined;
  if (input.mode === "content") {
    try {
      regex = new RegExp(input.pattern ?? "");
    } catch (err) {
      throw new ToolError(`Invalid regular expression: ${(err as Error).message}`);
    }
  }
  const glob = input.glob ? new Bun.Glob(input.glob) : undefined;
  const wanted = (file: string) => !glob || glob.match(input.glob!.includes("/") ? slashes(relative(input.path, file)) : basename(file));
  const visit = async (file: string): Promise<string[]> => {
    if (!regex) return [slashes(file)];
    if (BINARY.test(file) || (await stat(file)).size > MAX_SCAN_BYTES) return [];
    const buf = await readFile(file);
    if (buf.subarray(0, 8192).includes(0)) return [];
    const found: string[] = [];
    const lines = buf.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length && found.length <= MAX_RESULTS; i++) {
      if (regex.test(lines[i]!)) found.push(`${slashes(file)}:${i + 1}:${lines[i]!.slice(0, 300)}`);
    }
    return found;
  };
  const info = await stat(input.path).catch(() => undefined);
  if (!info) throw new ToolError(`Path not found: ${input.path}`);
  if (!info.isDirectory()) return wanted(input.path) ? visit(input.path).catch(() => []) : [];
  const files = ((await gitFiles(input.path, signal)) ?? (await walkFiles(input.path, signal))).filter(wanted).sort((a, b) => (slashes(a) < slashes(b) ? -1 : 1));
  // Several files are open at a time, and the answers keep the order of the list.
  const out: string[] = [];
  for (let i = 0; i < files.length && out.length <= MAX_RESULTS && !signal?.aborted; i += TOGETHER) {
    for (const found of await Promise.all(files.slice(i, i + TOGETHER).map((file) => visit(file).catch(() => [])))) out.push(...found);
  }
  return out;
}

export const searchTool: Tool = {
  readOnly: true,
  spec: {
    name: "search",
    description: `Search file contents with a regular expression (mode "content", the default) or list files (mode "files"). Returns at most ${MAX_RESULTS} results as path:line:text.`,
    schema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression. Required in content mode" },
        path: { type: "string", description: "File or directory to search, default the working directory" },
        glob: { type: "string", description: 'Only files matching this glob, such as "*.ts"' },
        mode: { type: "string", description: '"content" or "files"' },
      },
      required: [],
      additionalProperties: false,
    },
  },
  async run(input, ctx) {
    const mode = input.mode === "files" ? "files" : "content";
    if (input.mode !== undefined && input.mode !== "files" && input.mode !== "content") throw new ToolError('mode must be "content" or "files".');
    if (mode === "content" && !input.pattern) throw new ToolError("pattern is required in content mode.");
    const request: SearchInput = { pattern: input.pattern as string | undefined, path: abs(ctx.cwd, String(input.path ?? ".")), glob: input.glob as string | undefined, mode };
    let lines: string[];
    if (await ripgrepAvailable(ctx.cwd)) {
      const r = await execArgv(ripgrepArgv(request), { cwd: ctx.cwd, timeoutMs: 60_000, cap: 400_000, signal: ctx.signal });
      if (r.timedOut) throw new ToolError("Search timed out after 60s. Narrow the path or glob.");
      lines = r.output.split(/\r?\n/).filter(Boolean);
      // ripgrep exits 1 for "no match" and 2 for a real error such as a bad pattern.
      if (r.exitCode === 2 && lines.length > 0 && lines.every((l) => !/^.+:\d+:/.test(l))) throw new ToolError(lines.slice(0, 5).join("\n"));
      if (mode === "files") lines.sort();
    } else {
      lines = await scan(request, ctx.signal);
    }
    const prefix = slashes(abs(ctx.cwd, ".")) + "/";
    lines = lines.map((l) => (l.startsWith(prefix) ? l.slice(prefix.length) : l));
    if (lines.length === 0) return mode === "files" ? "No files found." : "No matches.";
    const more = lines.length > MAX_RESULTS ? `\n[More than ${MAX_RESULTS} results. Narrow the pattern, path or glob.]` : "";
    return lines.slice(0, MAX_RESULTS).join("\n") + more;
  },
};
