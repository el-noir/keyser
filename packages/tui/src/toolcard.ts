// One tool call in the transcript: a line saying what the agent did, the change as a diff for edits, and the first
// lines of what came back when it failed.
import { truncateToWidth, type Component } from "@earendil-works/pi-tui";
import type { ToolResult } from "@agent-harness/core/types.ts";
import { cyan, dim, green, red } from "./theme.ts";

/** Most lines of a diff or an error shown before the rest is summarised. */
const MAX_LINES = 12;

const oneLine = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim();

/** What the call does, in a few words. */
export function describeCall(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case "read":
      return `read ${oneLine(input.path)}${input.offset ? ` from line ${input.offset}` : ""}`;
    case "write":
      return `write ${oneLine(input.path)}`;
    case "edit":
      return `edit ${oneLine(input.path)}`;
    case "search":
      return `search ${oneLine(input.pattern ?? input.query ?? "")}${input.path ? ` in ${oneLine(input.path)}` : ""}`;
    case "bash":
      return `$ ${oneLine(input.command)}`;
    default:
      return `${name} ${oneLine(JSON.stringify(input))}`;
  }
}

/** The change an edit or write makes, as removed and added lines. Nothing for other tools. */
export function diffLines(name: string, input: Record<string, unknown>): { sign: "+" | "-"; text: string }[] {
  const lines = (sign: "+" | "-", text: unknown) => (typeof text === "string" && text ? text.replace(/\n$/, "").split("\n").map((line) => ({ sign, text: line })) : []);
  if (name === "edit") return [...lines("-", input.old), ...lines("+", input.new)];
  if (name === "write") return lines("+", input.content);
  return [];
}

function clip<T>(rows: T[], more: (hidden: number) => T): T[] {
  return rows.length <= MAX_LINES ? rows : [...rows.slice(0, MAX_LINES), more(rows.length - MAX_LINES)];
}

export class ToolCard implements Component {
  private result: ToolResult | undefined;
  private declined = false;

  constructor(readonly name: string, private input: Record<string, unknown>) {}

  finish(result: ToolResult): void {
    this.result = result;
    this.declined = result.isError && result.output.startsWith("The user declined");
  }

  get done(): boolean {
    return this.result !== undefined;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const room = Math.max(10, width - 2);
    const mark = !this.result ? cyan("•") : this.declined ? dim("○") : this.result.isError ? red("✗") : green("✓");
    const rows = [` ${mark} ${truncateToWidth(describeCall(this.name, this.input), room - 2)}`];
    if (this.declined) return [...rows, `   ${dim("declined")}`];
    const diff = clip(diffLines(this.name, this.input).map((d) => (d.sign === "+" ? green : red)(truncateToWidth(`${d.sign} ${d.text.replace(/\t/g, "  ")}`, room - 3))), (n) => dim(`… ${n} more lines`));
    for (const row of diff) rows.push(`   ${row}`);
    if (this.result?.isError) {
      const error = clip(this.result.output.trim().split("\n"), (n) => `… ${n} more lines`);
      for (const row of error) rows.push(`   ${dim(truncateToWidth(row.replace(/\t/g, "  "), room - 3))}`);
    }
    return rows;
  }
}
