// lsp: the language server's answers for the model (where a name is defined, where it is used, what is wrong with
// a file), and the check that adds a file's new errors to the result of the edit that caused them.
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { untilStopped } from "@agent-harness/core/loop/ask.ts";
import { ToolError, type Tool, type ToolContext, type ToolOutput } from "@agent-harness/core/tools/types.ts";
import { LspError, type Diagnostic, type Location, type LspHub } from "./client.ts";

const KINDS: Record<number, string> = { 2: "module", 3: "namespace", 5: "class", 6: "method", 7: "property", 8: "field", 9: "constructor", 10: "enum", 11: "interface", 12: "function", 13: "variable", 14: "constant", 22: "enum member", 23: "struct", 26: "type parameter" };
const LEVEL = ["", "error", "warning", "info", "hint"];
const MAX_PLACES = 60;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where `symbol` sits: on the given line, or on the first line that has it as a whole word. Lines and columns count from 1. */
export function locate(text: string, symbol: string, line?: number): { line: number; column: number } | undefined {
  const lines = text.split("\n");
  const word = new RegExp(`(?<![\\w$])${escape(symbol)}(?![\\w$])`);
  const columnIn = (row: string) => {
    const at = word.exec(row)?.index ?? row.indexOf(symbol);
    return at < 0 ? undefined : at + 1;
  };
  if (line !== undefined) {
    const column = lines[line - 1] === undefined ? undefined : columnIn(lines[line - 1]!);
    return column === undefined ? undefined : { line, column };
  }
  for (let i = 0; i < lines.length; i++) {
    if (word.test(lines[i]!)) return { line: i + 1, column: word.exec(lines[i]!)!.index + 1 };
  }
  return undefined;
}

export function formatProblems(problems: Diagnostic[], worst = 4): string[] {
  return problems
    .filter((d) => d.severity <= worst)
    .sort((a, b) => a.severity - b.severity || a.line - b.line)
    .map((d) => `line ${d.line}: ${LEVEL[d.severity] ?? "error"}: ${d.message.replace(/\s*\n\s*/g, " ")}`);
}

function places(cwd: string, found: Location[]): string {
  const cache = new Map<string, string[]>();
  const rows = found.slice(0, MAX_PLACES).map((loc) => {
    let lines = cache.get(loc.path);
    if (!lines) {
      try {
        lines = readFileSync(loc.path, "utf8").split("\n");
      } catch {
        lines = [];
      }
      cache.set(loc.path, lines);
    }
    const shown = relative(cwd, loc.path);
    return `${shown.startsWith("..") ? loc.path : shown}:${loc.line}: ${(lines[loc.line - 1] ?? "").trim().slice(0, 160)}`;
  });
  return rows.join("\n") + (found.length > MAX_PLACES ? `\n… and ${found.length - MAX_PLACES} more` : "");
}

export function lspTool(hub: LspHub): Tool {
  return {
    readOnly: true,
    spec: {
      name: "lsp",
      description:
        'Ask the language server, which understands the code the way the compiler does: "definition" (where a name is declared), "references" (every place it is used, safer than text search before a rename), "hover" (its type and docs), "symbols" (a file\'s outline, or with no path, names across the project matching symbol), "diagnostics" (errors and warnings in a file now). Name the symbol by its text; line narrows it when the name appears more than once.',
      schema: {
        type: "object",
        properties: {
          action: { type: "string", description: "definition, references, hover, symbols or diagnostics" },
          path: { type: "string", description: "The file" },
          symbol: { type: "string", description: "The name to ask about, exactly as written in the file" },
          line: { type: "integer", description: "The line the name is on, counting from 1. Defaults to its first use in the file" },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    run: (input, ctx) => untilStopped(answer(hub, input, ctx), ctx.signal),
  };
}

async function answer(hub: LspHub, input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const action = String(input.action ?? "");
  const symbol = String(input.symbol ?? "").trim();
  if (!["definition", "references", "hover", "symbols", "diagnostics"].includes(action)) throw new ToolError("action must be definition, references, hover, symbols or diagnostics.");
  try {
    if (action === "symbols" && !input.path) {
      if (!symbol) throw new ToolError("Give a path for a file's outline, or a symbol to look for across the project.");
      const running = hub.running();
      if (!running.length) throw new ToolError("No language server is running yet. Ask about a file first (for example symbols with a path), and project-wide search works after that.");
      const found = (await Promise.all(running.map((c) => c.workspaceSymbols(symbol).catch(() => [])))).flat();
      if (!found.length) return `Nothing named like "${symbol}" was found in the project.`;
      return found.slice(0, MAX_PLACES).map((s) => `${KINDS[s.kind] ?? "symbol"} ${s.name}  ${relative(ctx.cwd, s.path)}:${s.line}`).join("\n");
    }
    if (!input.path) throw new ToolError("Give the path of the file.");
    const path = isAbsolute(String(input.path)) ? String(input.path) : resolve(ctx.cwd, String(input.path));
    if (!existsSync(path)) throw new ToolError(`File not found: ${String(input.path)}`);
    const server = await hub.open(path);
    if (!server) throw new ToolError(hub.handles(path) ? "The language server was not started for this project, so use search and read instead." : `No language server handles ${String(input.path)}. Use search and read instead.`);
    if ("missing" in server) throw new ToolError(`No ${server.missing.language} language server is installed, so use search and read instead. To get one: ${server.missing.install}`);
    const { client, languageId } = server;

    if (action === "diagnostics") {
      const problems = await client.check(path, languageId, 20_000);
      if (problems === undefined) return "The language server has not reported on this file yet. It may still be loading the project; try again in a moment.";
      const rows = formatProblems(problems, 2);
      return rows.length ? rows.slice(0, 50).join("\n") + (rows.length > 50 ? `\n… and ${rows.length - 50} more` : "") : "No errors or warnings in this file.";
    }
    if (action === "symbols") {
      const outline = await client.symbols(path, languageId);
      return outline.length ? outline.slice(0, 300).map((s) => `${"  ".repeat(s.depth)}${KINDS[s.kind] ?? "symbol"} ${s.name}  :${s.line}`).join("\n") : "The language server found no named symbols in this file.";
    }
    if (!symbol) throw new ToolError(`Give the symbol to ask about, exactly as written in the file.`);
    const line = typeof input.line === "number" ? input.line : undefined;
    const at = locate(readFileSync(path, "utf8"), symbol, line);
    if (!at) throw new ToolError(line === undefined ? `"${symbol}" does not appear in ${String(input.path)}.` : `"${symbol}" is not on line ${line} of ${String(input.path)}. Read the file to find its line, or leave line out.`);
    if (action === "hover") return (await client.hover(path, languageId, at.line, at.column)) || `The language server has nothing to say about "${symbol}" there.`;
    const found = action === "definition" ? await client.definition(path, languageId, at.line, at.column) : (await client.references(path, languageId, at.line, at.column)).sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
    if (!found.length) return action === "definition" ? `No definition was found for "${symbol}".` : `No uses of "${symbol}" were found.`;
    return `${found.length} ${action === "definition" ? (found.length === 1 ? "definition" : "definitions") : found.length === 1 ? "place" : "places"}:\n${places(ctx.cwd, found)}`;
  } catch (err) {
    if (err instanceof LspError) throw new ToolError(`The language server failed: ${err.message}. Use search and read instead.`);
    throw err;
  }
}

/**
 * Wraps write or edit so that errors the change left in the file come back with the result, while the model
 * still has the change in mind. Only errors are added, and nothing is added when the file is clean, when no
 * server handles it, or when the server does not answer in time.
 */
export function withProblems(tool: Tool, hub: LspHub, waitMs = 6000): Tool {
  return {
    ...tool,
    async run(input, ctx) {
      const result = await tool.run(input, ctx);
      const path = typeof input.path === "string" ? (isAbsolute(input.path) ? input.path : resolve(ctx.cwd, input.path)) : undefined;
      if (!path) return result;
      let rows: string[] = [];
      try {
        const server = await hub.open(path);
        if (!server || "missing" in server) return result;
        // One that has said nothing so far gets a shorter moment, and its whole time again once it has reported.
        const wait = server.client.mute ? waitMs / 6 : waitMs;
        rows = formatProblems((await untilStopped(server.client.check(path, server.languageId, wait), ctx.signal)) ?? [], 1);
      } catch {
        return result;
      }
      if (!rows.length) return result;
      const note = `\n\nThe language server reports ${rows.length} error${rows.length === 1 ? "" : "s"} in this file now:\n${rows.slice(0, 10).join("\n")}${rows.length > 10 ? `\n… and ${rows.length - 10} more` : ""}`;
      return typeof result === "string" ? result + note : ({ ...result, text: result.text + note } satisfies ToolOutput);
    },
  };
}
