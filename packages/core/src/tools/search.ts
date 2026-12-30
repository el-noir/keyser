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

/** The built-in scan: the same answers as ripgrep for ordinary patterns, without ignore-file support. */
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
  const out: string[] = [];
  const visit = async (file: string): Promise<void> => {
    if (!wanted(file)) return;
    if (!regex) return void out.push(slashes(file));
    if ((await stat(file)).size > MAX_SCAN_BYTES) return;
    const buf = await readFile(file);
    if (buf.subarray(0, 8192).includes(0)) return;
    const lines = buf.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length && out.length <= MAX_RESULTS; i++) {
      if (regex.test(lines[i]!)) out.push(`${slashes(file)}:${i + 1}:${lines[i]!.slice(0, 300)}`);
    }
  };
  const walk = async (dir: string): Promise<void> => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      if (out.length > MAX_RESULTS || signal?.aborted) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(full).catch(() => {});
      } else if (entry.isFile()) {
        await visit(full).catch(() => {});
      }
    }
  };
  const info = await stat(input.path).catch(() => undefined);
  if (!info) throw new ToolError(`Path not found: ${input.path}`);
  await (info.isDirectory() ? walk(input.path) : visit(input.path));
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
