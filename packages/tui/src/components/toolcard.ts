// One tool call in the transcript: what the agent did, the change as a diff for edits, what a command printed, and
// the first lines of the error when it failed.
import { pulse } from "../style/motion.ts";
import { truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import type { ToolResult } from "@agent-harness/core/types.ts";
import { pad, spread } from "./panel.ts";
import { clean, spelled } from "../style/harmless.ts";
import { bold, cyan, dim, green, red, underline } from "../style/theme.ts";

/** Most lines of a diff, an output or an error shown before the rest is summarised. */
const MAX_LINES = 12;
/** Most lines of a command's output shown when it worked. */
const MAX_OUTPUT = 5;

const oneLine = (text: unknown) => spelled(String(text ?? "")).replace(/\s+/g, " ").trim();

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
    case "remember":
      return ["Remember", `${input.about === "user" ? "about you" : "about this project"}: ${oneLine(input.note)}`];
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
      return [oneLine(name), oneLine(JSON.stringify(input))];
  }
}

/** The steps of a task list as the model wrote it: `[ ]`, `[~]` and `[x]`. */
export function todoRows(items: unknown): { mark: " " | "~" | "x"; text: string }[] {
  return String(items ?? "").split("\n").flatMap((line) => {
    const m = /^\s*(?:[-*]\s*)?\[(.?)\]\s*(.+?)\s*$/.exec(line);
    if (!m) return [];
    return [{ mark: /x/i.test(m[1]!) ? ("x" as const) : m[1]!.trim() ? ("~" as const) : (" " as const), text: clean(m[2]!) }];
  });
}

/** What the call does, in a few words. */
export const describeCall = (name: string, input: Record<string, unknown>) => callParts(name, input).join(" ");

/** The change an edit or write makes, as removed and added lines. Nothing for other tools. */
export function diffLines(name: string, input: Record<string, unknown>): { sign: "+" | "-"; text: string }[] {
  const lines = (sign: "+" | "-", text: unknown) => (typeof text === "string" && text ? spelled(text).replace(/\n$/, "").split("\n").map((line) => ({ sign, text: line })) : []);
  if (name === "edit") return [...lines("-", input.old), ...lines("+", input.new)];
  if (name === "write") return lines("+", input.content);
  return [];
}

export type DiffStyle = "auto" | "split" | "inline";
let diffStyle: DiffStyle = "auto";
/** How an edit is drawn: old beside new, old above new, or beside when the window is wide enough. */
export const setDiffStyle = (style: DiffStyle): void => {
  diffStyle = style;
};
/** The narrowest card that still shows an edit as two columns. */
const SPLIT_FROM = 96;

/** Where two lines differ: how many characters they share at the start and at the end. */
export function sharedEnds(a: string, b: string): [start: number, end: number] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return [start, end];
}

/** One side of a changed line, with the part that differs from its partner underlined. */
function marked(text: string, other: string | undefined, width: number, colour: (text: string) => string): string {
  const flat = text.replace(/\t/g, "  ");
  if (other === undefined || visibleWidth(flat) > width || flat.length !== [...flat].length) return colour(truncateToWidth(flat, width));
  const [start, end] = sharedEnds(flat, other.replace(/\t/g, "  "));
  const middle = flat.slice(start, flat.length - end);
  // Lines with nothing in common are not worth marking: the whole line is the change.
  if (!middle || start + end < 4) return colour(flat);
  return `${colour(flat.slice(0, start))}${colour(bold(underline(middle)))}${colour(flat.slice(flat.length - end))}`;
}

/** An edit as rows: old beside new when `split`, old above new otherwise. Lines that pair up show where they differ. */
export function editRows(input: Record<string, unknown>, width: number, split: boolean): string[] {
  const lines = (text: unknown) => (typeof text === "string" && text ? spelled(text).replace(/\n$/, "").split("\n") : []);
  const before = lines(input.old);
  const after = lines(input.new);
  const paired = before.length === after.length;
  // A line that is the same on both sides is context, not a change: it is drawn faint and without a sign.
  const same = (i: number) => paired && before[i] === after[i];
  const quiet = (line: string, room: number) => dim(`  ${truncateToWidth(line.replace(/\t/g, "  "), room)}`);
  if (!split) {
    if (paired && before.some((_, i) => same(i))) {
      // Old and new line by line, so the lines they share are shown once.
      return before.flatMap((line, i) => (same(i) ? [quiet(line, width - 2)] : [`${red("-")} ${marked(line, after[i], width - 2, red)}`, `${green("+")} ${marked(after[i]!, line, width - 2, green)}`]));
    }
    return [
      ...before.map((line, i) => `${red("-")} ${marked(line, paired ? after[i] : undefined, width - 2, red)}`),
      ...after.map((line, i) => `${green("+")} ${marked(line, paired ? before[i] : undefined, width - 2, green)}`),
    ];
  }
  const column = Math.floor((width - 3) / 2);
  const rows: string[] = [];
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    if (same(i)) {
      rows.push(`${pad(quiet(before[i]!, column - 2), column)} ${dim("│")} ${quiet(after[i]!, column - 2)}`);
      continue;
    }
    const left = before[i] === undefined ? "" : `${red("-")} ${marked(before[i]!, paired ? after[i] : undefined, column - 2, red)}`;
    const right = after[i] === undefined ? "" : `${green("+")} ${marked(after[i]!, paired ? before[i] : undefined, column - 2, green)}`;
    rows.push(`${pad(left, column)} ${dim("│")} ${right}`);
  }
  return rows;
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
  /** What an edit or write changes, worked out once: a file can be long. */
  private readonly diff: ReturnType<typeof diffLines>;
  /** A finished card does not change, and a long session holds thousands. Each is drawn once per width and style. */
  private drawn: { width: number; style: DiffStyle; rows: string[] } | undefined;

  constructor(readonly name: string, readonly input: Record<string, unknown>) {
    this.diff = diffLines(name, input);
  }

  finish(result: ToolResult): void {
    this.drawn = undefined;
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

  invalidate(): void {
    this.drawn = undefined;
  }

  /** The few words at the right end of the first row: how big the change was, or how long it took. */
  private note(): string {
    const added = this.diff.filter((d) => d.sign === "+").length;
    const removed = this.diff.length - added;
    if (this.name === "todo") return "";
    if (this.diff.length) return [added ? green(`+${added}`) : "", removed ? red(`-${removed}`) : ""].filter(Boolean).join(" ");
    if (!this.result || this.result.isError) return "";
    if (this.name === "bash") return dim(seconds(this.took));
    const lines = this.result.output.trim() ? this.result.output.trim().split("\n").length : 0;
    return dim(`${lines} ${lines === 1 ? "line" : "lines"}`);
  }

  render(width: number): string[] {
    if (this.drawn?.width !== width || this.drawn.style !== diffStyle) this.drawn = { width, style: diffStyle, rows: [this.head(width), ...this.body(width)] };
    // Of a call that is still going on, only the mark at the front moves.
    else if (!this.result) this.drawn.rows = [this.head(width), ...this.drawn.rows.slice(1)];
    return this.drawn.rows;
  }

  private head(width: number): string {
    const room = Math.max(20, width - 2);
    const mark = !this.result ? cyan(pulse()) : this.declined ? dim("⊘") : this.result.isError ? red("●") : green("●");
    const [verb, what] = callParts(this.name, this.input);
    const note = this.declined ? dim("declined") : this.note();
    const left = `${mark} ${bold(verb.padEnd(6))} ${truncateToWidth(what, Math.max(8, room - 12 - note.replace(/\x1b\[[0-9;]*m/g, "").length))}`;
    return ` ${spread(left, note, room)}`;
  }

  private body(width: number): string[] {
    const body = Math.max(20, width - 2) - 5;
    const rows: string[] = [];
    const gutter = (row: string) => rows.push(`   ${dim("│")} ${row}`);
    const fit = (text: string) => truncateToWidth(text.replace(/\t/g, "  "), body);
    if (this.declined) return rows;
    if (this.name === "todo") {
      for (const row of clip(todoRows(this.input.items).map((s) => (s.mark === "x" ? dim(fit(`✓ ${s.text}`)) : s.mark === "~" ? bold(fit(`▸ ${s.text}`)) : fit(`○ ${s.text}`))), 20, (n) => dim(`… ${n} more steps`))) gutter(row);
    }
    // Side by side only helps when both sides can be read whole; a long line is better off with the full width.
    const widest = this.diff.reduce((n, d) => Math.max(n, visibleWidth(d.text.replace(/\t/g, "  "))), 0);
    const split = diffStyle === "split" || (diffStyle === "auto" && width - 2 >= SPLIT_FROM && widest <= Math.floor((body - 3) / 2) - 2);
    const diff = this.name === "edit" ? editRows(this.input, body, split) : this.diff.map((d) => green(fit(`${d.sign} ${d.text}`)));
    for (const row of clip(diff, MAX_LINES, (n) => dim(`… ${n} more lines`))) gutter(row);
    if (this.result?.isError) {
      for (const row of clip(clean(this.result.output).trim().split("\n"), MAX_LINES, (n) => `… ${n} more lines`)) gutter(red(fit(row)));
    } else if (this.result && this.name === "bash" && this.result.output.trim()) {
      for (const row of clip(clean(this.result.output).trim().split("\n"), MAX_OUTPUT, (n) => `… ${n} more lines`)) gutter(dim(fit(row)));
    }
    return rows;
  }
}
