// Turns what the engine reports into what the chat shows. No React and no Electron here, so it is easy to test.
import type { AskView, ChatEvent, ChatState, Item, ReceiptView, Step } from "@protocol/messages.ts";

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

function addText(turns: Turn[], text: string): Turn[] {
  const end = last(last(turns)?.blocks ?? []);
  if (end?.kind !== "text") return addBlock(turns, { kind: "text", text });
  return onTurn(turns, (t) => ({ ...t, blocks: [...t.blocks.slice(0, -1), { kind: "text", text: end.text + text }] }));
}

function addItem(turns: Turn[], item: Item, working: boolean): Turn[] {
  switch (item.kind) {
    case "user":
      return item.waiting || working ? addBlock(turns, { kind: "said", text: item.text }) : [...turns, { id: (last(turns)?.id ?? 0) + 1, asked: item.text, blocks: [] }];
    case "text":
      return addBlock(turns, { kind: "text", text: item.text });
    case "step": {
      const end = last(last(turns)?.blocks ?? []);
      if (end?.kind !== "steps") return addBlock(turns, { kind: "steps", steps: [item.step] });
      return onTurn(turns, (t) => ({ ...t, blocks: [...t.blocks.slice(0, -1), { kind: "steps", steps: [...end.steps, item.step] }] }));
    }
    case "note":
      return addBlock(turns, { kind: "note", text: item.text, tone: item.tone });
    case "receipt":
      return onTurn(turns, (t) => ({ ...t, receipt: item.receipt }));
  }
}

const updateStep = (turns: Turn[], step: Step) =>
  onTurn(turns, (t) => ({ ...t, blocks: t.blocks.map((b) => (b.kind === "steps" && b.steps.some((s) => s.n === step.n) ? { ...b, steps: b.steps.map((s) => (s.n === step.n ? step : s)) } : b)) }));

export function apply(talk: Talk, event: ChatEvent, now = Date.now()): Talk {
  switch (event.type) {
    case "ready":
      return { ...emptyTalk(), status: "ready", state: event.state, turns: event.items.reduce<Turn[]>((turns, item) => addItem(turns, item, false), []) };
    case "state":
      return { ...talk, state: event.state };
    case "item":
      return { ...talk, turns: addItem(talk.turns, event.item, talk.since !== null), activity: "" };
    case "delta":
      return { ...talk, turns: addText(talk.turns, event.text), activity: "" };
    case "step":
      return { ...talk, turns: updateStep(talk.turns, event.step) };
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
      return { ...talk, since: null, activity: "", plan: [], asks: [], turns: talk.since === null ? talk.turns : onTurn(talk.turns, (t) => ({ ...t, seconds: (now - talk.since!) / 1000 })) };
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
