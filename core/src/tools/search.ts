// search: file contents by regex, or file names by glob. Uses ripgrep when installed, grep and find otherwise.
import { exec } from "./bash.ts";
import { abs } from "./files.ts";
import { ToolError, type Tool } from "./types.ts";

const MAX_RESULTS = 200;
const SKIP_DIRS = [".git", "node_modules", ".venv", "__pycache__", "target", "dist"];

const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

let hasRg: Promise<boolean> | undefined;
function ripgrepAvailable(ctx: { cwd: string; spillDir: string }): Promise<boolean> {
  hasRg ??= exec("command -v rg", { cwd: ctx.cwd, timeoutMs: 5000, cap: 1000, spillDir: ctx.spillDir }).then((r) => r.exitCode === 0, () => false);
  return hasRg;
}

/** Builds the shell command. Exported so both backends can be tested on any machine. */
export function searchCommand(input: { pattern?: string; path: string; glob?: string; mode: "content" | "files" }, rg: boolean): string {
  const path = q(input.path);
  if (input.mode === "files") {
    if (rg) return `rg --files --hidden -g '!.git' ${input.glob ? `-g ${q(input.glob)}` : ""} -- ${path} | sort`;
    const prune = SKIP_DIRS.map((d) => `-name ${q(d)}`).join(" -o ");
    const name = input.glob ? `-name ${q(input.glob.split("/").pop() ?? "*")}` : "";
    return `find ${path} \\( ${prune} \\) -prune -o -type f ${name} -print | sort`;
  }
  const pattern = q(input.pattern ?? "");
  if (rg) return `rg -n --no-heading --hidden -g '!.git' --max-columns 300 --max-columns-preview ${input.glob ? `-g ${q(input.glob)}` : ""} -e ${pattern} -- ${path}`;
  const excludes = SKIP_DIRS.map((d) => `--exclude-dir=${q(d)}`).join(" ");
  const include = input.glob ? `--include=${q(input.glob.split("/").pop() ?? "*")}` : "";
  return `grep -rnIE ${excludes} ${include} -e ${pattern} -- ${path} | cut -c1-400`;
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
    const rg = await ripgrepAvailable(ctx);
    const command = searchCommand(
      { pattern: input.pattern as string | undefined, path: abs(ctx.cwd, String(input.path ?? ".")), glob: input.glob as string | undefined, mode },
      rg,
    );
    // The pipe to head bounds the work on huge trees; pipefail is off, so grep's "no match" status is read from the output.
    const r = await exec(`${command} 2>&1 | head -n ${MAX_RESULTS + 1}`, { cwd: ctx.cwd, timeoutMs: 60_000, cap: 1_000_000, spillDir: ctx.spillDir, signal: ctx.signal });
    if (r.timedOut) throw new ToolError("Search timed out after 60s. Narrow the path or glob.");
    const prefix = abs(ctx.cwd, ".") + "/";
    const lines = r.output.split("\n").filter(Boolean).map((l) => (l.startsWith(prefix) ? l.slice(prefix.length) : l));
    if (lines.length === 0) return mode === "files" ? "No files found." : "No matches.";
    if (lines.length === 1 && /^(rg|grep|find): /.test(lines[0]!)) throw new ToolError(lines[0]!);
    const shown = lines.slice(0, MAX_RESULTS);
    const more = lines.length > MAX_RESULTS ? `\n[More than ${MAX_RESULTS} results. Narrow the pattern, path or glob.]` : "";
    return shown.join("\n") + more;
  },
};
