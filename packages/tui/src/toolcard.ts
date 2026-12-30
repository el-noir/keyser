// One tool call in the transcript: what the agent did, the change as a diff for edits, what a command printed, and
// the first lines of the error when it failed.
import { pulse } from "./motion.ts";
import { truncateToWidth, type Component } from "@earendil-works/pi-tui";
import type { ToolResult } from "@agent-harness/core/types.ts";
import { spread } from "./panel.ts";
import { bold, cyan, dim, green, red } from "./theme.ts";

/** Most lines of a diff, an output or an error shown before the rest is summarised. */
const MAX_LINES = 12;
/** Most lines of a command's output shown when it worked. */
const MAX_OUTPUT = 5;

const oneLine = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim();

/** The verb and the object of a call, for the card's first row. */
export function callParts(name: string, input: Record<string, unknown>): [verb: string, what: string] {
  switch (name) {
    case "read":
      return ["Read", `${oneLine(input.path)}${input.offset ? ` from line ${input.offset}` : ""}`];
    case "write":
      return ["Write", oneLine(input.path)];
    case "edit":
      return ["Edit", oneLine(input.path)];
    case "search":
      return ["Search", `${oneLine(input.pattern ?? input.glob ?? "")}${input.path ? ` in ${oneLine(input.path)}` : ""}`];
    case "bash":
      return ["Run", `${oneLine(input.command)}${input.background === true ? "  (in the background)" : ""}`];
    case "job":
      return ["Job", `${oneLine(input.action)} ${oneLine(input.id)}`.trim()];
    case "ask":
      return ["Ask", oneLine(input.question)];
    case "todo": {
      const steps = todoRows(input.items);
      return ["Plan", `${steps.filter((s) => s.mark === "x").length} of ${steps.length} done`];
    }
    case "web_search":
      return ["Web", oneLine(input.query)];
    case "web_fetch":
      return ["Fetch", oneLine(input.url)];
    case "task":
      return ["Helper", oneLine(input.description)];
    case "lsp":
      return ["Code", `${oneLine(input.action)} ${oneLine(input.symbol ?? "")}${input.path ? ` in ${oneLine(input.path)}` : ""}`.replace(/\s+/g, " ").trim()];
    case "browser":
      return ["Browser", `${oneLine(input.action)} ${oneLine(input.url ?? input.target ?? "")}${input.action === "type" ? ` ← ${oneLine(input.text)}` : ""}`.trim()];
    case "tool_search":
      return ["Tools", oneLine(input.query) || "list all"];
    case "tool_call":
      return [oneLine(input.name).replace("__", " · "), oneLine(input.args) === "{}" ? "" : oneLine(input.args)];
    case "skill":
      return ["Skill", oneLine(input.name)];
    default:
      return [name, oneLine(JSON.stringify(input))];
  }
}

/** The steps of a task list as the model wrote it: `[ ]`, `[~]` and `[x]`. */
export function todoRows(items: unknown): { mark: " " | "~" | "x"; text: string }[] {
  return String(items ?? "").split("\n").flatMap((line) => {
    const m = /^\s*(?:[-*]\s*)?\[(.?)\]\s*(.+?)\s*$/.exec(line);
    if (!m) return [];
    return [{ mark: /x/i.test(m[1]!) ? ("x" as const) : m[1]!.trim() ? ("~" as const) : (" " as const), text: m[2]! }];
  });
}

/** What the call does, in a few words. */
export const describeCall = (name: string, input: Record<string, unknown>) => callParts(name, input).join(" ");

/** The change an edit or write makes, as removed and added lines. Nothing for other tools. */
export function diffLines(name: string, input: Record<string, unknown>): { sign: "+" | "-"; text: string }[] {
  const lines = (sign: "+" | "-", text: unknown) => (typeof text === "string" && text ? text.replace(/\n$/, "").split("\n").map((line) => ({ sign, text: line })) : []);
  if (name === "edit") return [...lines("-", input.old), ...lines("+", input.new)];
  if (name === "write") return lines("+", input.content);
  return [];
}

function clip<T>(rows: T[], max: number, more: (hidden: number) => T): T[] {
  return rows.length <= max ? rows : [...rows.slice(0, max), more(rows.length - max)];
}

const seconds = (ms: number) => (ms < 1000 ? "" : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`);

export class ToolCard implements Component {
  private result: ToolResult | undefined;
  private declined = false;
  private started = Date.now();
  private took = 0;

  constructor(readonly name: string, private input: Record<string, unknown>) {}

  finish(result: ToolResult): void {
    this.result = result;
    this.took = Date.now() - this.started;
    this.declined = result.isError && result.output.startsWith("The user declined");
  }

  /** Starts the clock again, so time spent waiting for the user's OK is not counted as the command's. */
  restart(): void {
    this.started = Date.now();
  }

  get done(): boolean {
    return this.result !== undefined;
  }

  invalidate(): void {}

  /** The few words at the right end of the first row: how big the change was, or how long it took. */
  private note(): string {
    const diff = diffLines(this.name, this.input);
    const added = diff.filter((d) => d.sign === "+").length;
    const removed = diff.length - added;
    if (diff.length) return [added ? green(`+${added}`) : "", removed ? red(`-${removed}`) : ""].filter(Boolean).join(" ");
    if (!this.result || this.result.isError) return "";
    if (this.name === "bash") return dim(seconds(this.took));
    const lines = this.result.output.trim() ? this.result.output.trim().split("\n").length : 0;
    return dim(`${lines} ${lines === 1 ? "line" : "lines"}`);
  }

  render(width: number): string[] {
    const room = Math.max(20, width - 2);
    const body = room - 5;
    const mark = !this.result ? cyan(pulse()) : this.declined ? dim("⊘") : this.result.isError ? red("●") : green("●");
    const [verb, what] = callParts(this.name, this.input);
    const note = this.declined ? dim("declined") : this.note();
    const head = `${mark} ${bold(verb.padEnd(6))} ${truncateToWidth(what, Math.max(8, room - 12 - note.replace(/\x1b\[[0-9;]*m/g, "").length))}`;
    const rows = [` ${spread(head, note, room)}`];
    const gutter = (row: string) => rows.push(`   ${dim("│")} ${row}`);
    const fit = (text: string) => truncateToWidth(text.replace(/\t/g, "  "), body);
    if (this.declined) return rows;
    if (this.name === "todo") {
      for (const row of clip(todoRows(this.input.items).map((s) => (s.mark === "x" ? dim(fit(`✓ ${s.text}`)) : s.mark === "~" ? bold(fit(`▸ ${s.text}`)) : fit(`○ ${s.text}`))), 20, (n) => dim(`… ${n} more steps`))) gutter(row);
    }
    for (const row of clip(diffLines(this.name, this.input).map((d) => (d.sign === "+" ? green : red)(fit(`${d.sign} ${d.text}`))), MAX_LINES, (n) => dim(`… ${n} more lines`))) gutter(row);
    if (this.result?.isError) {
      for (const row of clip(this.result.output.trim().split("\n"), MAX_LINES, (n) => `… ${n} more lines`)) gutter(red(fit(row)));
    } else if (this.result && this.name === "bash" && this.result.output.trim()) {
      for (const row of clip(this.result.output.trim().split("\n"), MAX_OUTPUT, (n) => `… ${n} more lines`)) gutter(dim(fit(row)));
    }
    return rows;
  }
}
