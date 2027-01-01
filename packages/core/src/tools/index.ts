// Tool registry: definitions, input validation, and execution with read-only calls in parallel.
import type { Profile } from "../model/profile.ts";
import type { JsonSchema, ToolCall, ToolResult } from "../types.ts";
import { bashTool } from "./bash.ts";
import { editTool, readTool, writeTool } from "./files.ts";
import { capOutput } from "./output.ts";
import { searchTool } from "./search.ts";
import { ToolError, type Tool, type ToolContext, type ToolOutput } from "./types.ts";

export { ToolError, type Tool, type ToolContext, type ToolOutput };

export const ALL_TOOLS: Record<string, Tool> = {
  read: readTool,
  write: writeTool,
  edit: editTool,
  search: searchTool,
  bash: bashTool,
};

/**
 * Tools that live outside the engine, in packages/tools. A profile may name them, and a session that cannot offer one
 * leaves it out: a headless run has nobody to `ask`, for example.
 */
export const OPTIONAL_TOOLS = ["web_search", "web_fetch", "ask", "todo", "job", "tool_search", "tool_call", "skill", "browser", "lsp", "task", "workers", "remember"];

/** The profile picks which tools are sent, and in what order. The order never changes within a session. */
export function toolsFor(profile: Profile, registry: Record<string, Tool | undefined> = ALL_TOOLS): Tool[] {
  return profile.tools.flatMap((name) => {
    const tool = registry[name];
    if (!tool && !OPTIONAL_TOOLS.includes(name)) throw new Error(`Profile ${profile.id} names unknown tool "${name}"`);
    return tool ?? [];
  });
}

export function validateInput(schema: JsonSchema, input: Record<string, unknown>): string | undefined {
  if ("__invalid_json" in input) return "The arguments were not valid JSON. Send the call again with a valid JSON object.";
  for (const key of schema.required) {
    if (input[key] === undefined || input[key] === null) return `Missing required argument "${key}".`;
  }
  for (const [key, value] of Object.entries(input)) {
    const prop = schema.properties[key];
    if (!prop) return `Unknown argument "${key}". Allowed: ${Object.keys(schema.properties).join(", ")}.`;
    if (value === undefined || value === null) continue;
    const ok =
      prop.type === "string" ? typeof value === "string"
      : prop.type === "integer" ? typeof value === "number" && Number.isInteger(value)
      : typeof value === "boolean";
    if (!ok) return `Argument "${key}" must be ${prop.type === "integer" ? "an integer" : `a ${prop.type}`}.`;
  }
  return undefined;
}

async function runOne(call: ToolCall, tools: Map<string, Tool>, ctx: ToolContext): Promise<ToolResult> {
  const base = { id: call.id, name: call.name };
  const tool = tools.get(call.name);
  if (!tool) return { ...base, output: `Unknown tool "${call.name}". Available: ${[...tools.keys()].join(", ")}.`, isError: true };
  const invalid = validateInput(tool.spec.schema, call.input);
  if (invalid) return { ...base, output: invalid, isError: true };
  try {
    const ran = await tool.run(call.input, ctx);
    const out = typeof ran === "string" ? { text: ran } : ran;
    const images = out.images?.length ? out.images : undefined;
    // A model that cannot see is told so, instead of being sent a picture its provider would reject.
    const blind = images && !ctx.profile.vision ? `\n[${images.length === 1 ? "A picture was" : `${images.length} pictures were`} returned, but this model cannot see pictures.]` : "";
    const output = capOutput(out.text + blind, ctx.profile.toolOutputCap, ctx.spillDir, call.name) || "(no output)";
    return { ...base, output, isError: false, ...(images ? (blind ? { shown: images } : { images }) : {}) };
  } catch (err) {
    if (ctx.signal?.aborted) throw err;
    const message = err instanceof ToolError ? err.message : `Tool crashed: ${err instanceof Error ? err.message : String(err)}`;
    return { ...base, output: capOutput(message, ctx.profile.toolOutputCap, ctx.spillDir, call.name), isError: true };
  }
}

/** Runs calls in order. Each unbroken run of read-only calls goes in parallel; anything that changes state runs alone. */
export async function executeCalls(calls: ToolCall[], toolList: Tool[], ctx: ToolContext): Promise<ToolResult[]> {
  const tools = new Map(toolList.map((t) => [t.spec.name, t]));
  const results: ToolResult[] = [];
  let i = 0;
  while (i < calls.length) {
    let j = i;
    while (j < calls.length && tools.get(calls[j]!.name)?.readOnly) j++;
    if (j === i) j = i + 1;
    results.push(...(await Promise.all(calls.slice(i, j).map((c) => runOne(c, tools, ctx)))));
    i = j;
  }
  return results;
}
