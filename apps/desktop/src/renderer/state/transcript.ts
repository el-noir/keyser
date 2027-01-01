// Turns what the engine reports into what the chat shows. No React and no Electron here, so it is easy to test.
import { withDelta, type AskView, type ChatEvent, type ChatState, type Item, type ReceiptView, type Step } from "@protocol/messages.ts";

export type Block =
  | { kind: "text"; text: string }
  | { kind: "steps"; steps: Step[] }
  | { kind: "note"; text: string; tone: "quiet" | "warning" | "error" }
  /** Something the person added while the agent was working. */
  | { kind: "said"; text: string };

/** One message from the person and everything done about it. */
export interface Turn {
  id: number;
  asked: string;
  blocks: Block[];
  receipt?: ReceiptView;
  seconds?: number;
  /** When the work on it began and ended, and when each step did, by the step's number. Known only for work that was watched. */
  began?: number;
  ended?: number;
  times?: Record<number, [start: number, end?: number]>;
}

export interface Talk {
  status: "opening" | "ready" | "failed";
  failure: string;
  state: ChatState | null;
  turns: Turn[];
  asks: AskView[];
  /** When the work in progress started, or null when the agent is waiting for the person. */
  since: number | null;
  activity: string;
  plan: { mark: " " | "~" | "x"; text: string }[];
}

export const emptyTalk = (): Talk => ({ status: "opening", failure: "", state: null, turns: [], asks: [], since: null, activity: "", plan: [] });

const last = <T>(list: T[]) => list[list.length - 1];

function onTurn(turns: Turn[], change: (turn: Turn) => Turn): Turn[] {
  const turn = last(turns) ?? { id: 1, asked: "", blocks: [] };
  return [...turns.slice(0, -1), change(turn)];
}

const addBlock = (turns: Turn[], block: Block) => onTurn(turns, (t) => ({ ...t, blocks: [...t.blocks, block] }));

function addText(turns: Turn[], delta: { text: string; back?: number }): Turn[] {
  const end = last(last(turns)?.blocks ?? []);
  const text = withDelta(end?.kind === "text" ? end.text : "", delta);
  // Nothing is left of an answer that was lost before its first new word.
  return onTurn(turns, (t) => ({ ...t, blocks: [...(end?.kind === "text" ? t.blocks.slice(0, -1) : t.blocks), ...(text ? [{ kind: "text" as const, text }] : [])] }));
}

function addItem(turns: Turn[], item: Item, working: boolean, now?: number): Turn[] {
  switch (item.kind) {
    case "user":
      return item.waiting || working ? addBlock(turns, { kind: "said", text: item.text }) : [...turns, { id: (last(turns)?.id ?? 0) + 1, asked: item.text, blocks: [], ...(now === undefined ? {} : { began: now }) }];
    case "text":
      return addBlock(turns, { kind: "text", text: item.text });
    case "step": {
      const end = last(last(turns)?.blocks ?? []);
      const timed = (t: Turn): Turn => (now === undefined ? t : { ...t, times: { ...t.times, [item.step.n]: item.step.state === "running" ? [now] : [now, now] } });
      if (end?.kind !== "steps") return onTurn(addBlock(turns, { kind: "steps", steps: [item.step] }), timed);
      return onTurn(turns, (t) => timed({ ...t, blocks: [...t.blocks.slice(0, -1), { kind: "steps", steps: [...end.steps, item.step] }] }));
    }
    case "note":
      return addBlock(turns, { kind: "note", text: item.text, tone: item.tone });
    case "receipt":
      return onTurn(turns, (t) => ({ ...t, receipt: item.receipt }));
  }
}

const updateStep = (turns: Turn[], step: Step, now: number) =>
  onTurn(turns, (t) => ({ ...t, ...(t.times?.[step.n] && step.state !== "running" && t.times[step.n]![1] === undefined ? { times: { ...t.times, [step.n]: [t.times[step.n]![0], now] } } : {}), blocks: t.blocks.map((b) => (b.kind === "steps" && b.steps.some((s) => s.n === step.n) ? { ...b, steps: b.steps.map((s) => (s.n === step.n ? step : s)) } : b)) }));

export function apply(talk: Talk, event: ChatEvent, now = Date.now()): Talk {
  switch (event.type) {
    case "ready":
      return { ...emptyTalk(), status: "ready", state: event.state, turns: event.items.reduce<Turn[]>((turns, item) => addItem(turns, item, false), []) };
    case "state":
      return { ...talk, state: event.state };
    case "item":
      return { ...talk, turns: addItem(talk.turns, event.item, talk.since !== null, now), activity: "" };
    case "delta":
      return { ...talk, turns: addText(talk.turns, event), activity: "" };
    case "step":
      return { ...talk, turns: updateStep(talk.turns, event.step, now) };
    case "plan":
      return { ...talk, plan: event.steps };
    case "activity":
      return { ...talk, activity: event.text };
    case "ask":
      return { ...talk, asks: [...talk.asks, event.ask] };
    case "asked":
      return { ...talk, asks: talk.asks.filter((a) => a.id !== event.id) };
    case "working":
      return { ...talk, since: event.since, activity: "", plan: [] };
    case "idle":
      return { ...talk, since: null, activity: "", plan: [], asks: [], turns: talk.since === null ? talk.turns : onTurn(talk.turns, (t) => ({ ...t, seconds: (now - talk.since!) / 1000, ...(t.began === undefined ? {} : { ended: now }) })) };
    case "page":
      // For the main process, which passes it to the Browser panel.
      return talk;
    case "failed":
      return { ...talk, status: "failed", failure: event.message, since: null, asks: [], activity: "" };
  }
}

/** Splits a finished turn into the work, which can be folded away, and the answer that follows it. */
export function split(blocks: Block[]): { work: Block[]; answer: Block[] } {
  const end = blocks.findLastIndex((b) => b.kind === "steps" || b.kind === "said");
  return { work: blocks.slice(0, end + 1), answer: blocks.slice(end + 1) };
}

export interface StepRow {
  verb: string;
  steps: Step[];
}

/** Puts files read one after the other on one line. */
export function rows(steps: Step[]): StepRow[] {
  const out: StepRow[] = [];
  for (const step of steps) {
    const before = last(out);
    if (before && step.tool === "read" && last(before.steps)?.tool === "read" && step.state !== "failed" && last(before.steps)?.state !== "failed" && before.steps.length < 3) before.steps.push(step);
    else out.push({ verb: step.verb, steps: [step] });
  }
  return out;
}

/** What a run of steps came to, in a few words: "read 3 files, changed 2, ran 1 command". */
export function summary(steps: Step[]): string {
  const files = (tools: string[]) => new Set(steps.filter((s) => tools.includes(s.tool)).map((s) => s.path ?? s.n)).size;
  const [read, changed] = [files(["read"]), files(["edit", "write"])];
  const ran = steps.filter((s) => s.tool === "bash").length;
  const searched = steps.filter((s) => s.tool === "search" || s.tool === "web_search").length;
  const browsed = steps.filter((s) => s.tool === "browser").length;
  const other = steps.filter((s) => !["read", "edit", "write", "bash", "search", "web_search", "todo", "ask", "browser"].includes(s.tool)).length;
  const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);
  const parts = [
    read && `read ${read} ${plural(read, "file")}`,
    changed && `changed ${changed}${read ? "" : ` ${plural(changed, "file")}`}`,
    ran && `ran ${ran} ${plural(ran, "command")}`,
    searched && `searched ${searched} ${plural(searched, "time")}`,
    browsed && `used the browser ${browsed} ${plural(browsed, "time")}`,
    other && `${other} ${plural(other, "other step")}`,
  ].filter(Boolean);
  return parts.join(", ");
}

/** What a step is, for its colour: reading, changing, running, looking something up, or something else. */
export type StepKind = "read" | "edit" | "run" | "web" | "other";
const KINDS: Record<string, StepKind> = { read: "read", search: "read", lsp: "read", edit: "edit", write: "edit", bash: "run", job: "run", web_search: "web", web_fetch: "web", browser: "web" };
export const kindOf = (tool: string): StepKind => KINDS[tool] ?? "other";

export interface TapePart {
  /** `think` is the time between steps, which is the model's. */
  kind: StepKind | "think";
  /** Where it starts and how long it is, as parts of the whole from 0 to 1. */
  at: number;
  size: number;
  seconds: number;
  step?: Step;
}

/** Where the time of a turn went, in order: each step, and the model's time between them. Empty when it was not watched. */
export function tape(turn: Turn, now: number): { parts: TapePart[]; model: number; tools: number } {
  const none = { parts: [], model: 0, tools: 0 };
  if (turn.began === undefined) return none;
  const end = Math.max(turn.ended ?? now, turn.began + 1);
  const whole = end - turn.began;
  const steps = turn.blocks.flatMap((b) => (b.kind === "steps" ? b.steps : [])).filter((s) => turn.times?.[s.n]);
  const parts: TapePart[] = [];
  let at = turn.began;
  let tools = 0;
  const add = (kind: TapePart["kind"], from: number, to: number, step?: Step) => {
    if (to - from < 1 && !step) return;
    parts.push({ kind, at: (from - turn.began!) / whole, size: Math.max(0, to - from) / whole, seconds: (to - from) / 1000, ...(step ? { step } : {}) });
  };
  for (const step of steps) {
    const [start, finish] = turn.times![step.n]!;
    const [from, to] = [Math.max(at, Math.min(start, end)), Math.max(at, Math.min(finish ?? end, end))];
    add("think", at, from);
    add(kindOf(step.tool), from, to, step);
    tools += to - from;
    at = to;
  }
  add("think", at, end);
  return { parts, model: (whole - tools) / 1000, tools: tools / 1000 };
}
