// Turns what a conversation has come to into what the phone shows: one message from the person, and under it
// everything done about it. Nothing here touches the page, so it is easy to test.
import type { Item, ReceiptView, Step } from "@agent-harness/protocol/messages.ts";

export type Block =
  | { kind: "text"; text: string }
  | { kind: "steps"; steps: Step[] }
  | { kind: "note"; text: string; tone: "quiet" | "warning" | "error" }
  /** Something the person added while the agent was working. */
  | { kind: "said"; text: string };

export interface Turn {
  asked: string;
  blocks: Block[];
  receipt?: ReceiptView;
}

export function turns(items: Item[]): Turn[] {
  const all: Turn[] = [];
  const turn = () => all[all.length - 1] ?? all[all.push({ asked: "", blocks: [] }) - 1]!;
  for (const item of items) {
    if (item.kind === "user" && !item.waiting) {
      all.push({ asked: item.text, blocks: [] });
      continue;
    }
    const t = turn();
    const end = t.blocks[t.blocks.length - 1];
    if (item.kind === "user") t.blocks.push({ kind: "said", text: item.text });
    else if (item.kind === "receipt") t.receipt = item.receipt;
    else if (item.kind === "note") t.blocks.push({ kind: "note", text: item.text, tone: item.tone });
    else if (item.kind === "text") {
      if (end?.kind === "text") end.text += item.text;
      else t.blocks.push({ kind: "text", text: item.text });
    } else if (end?.kind === "steps") end.steps.push(item.step);
    else t.blocks.push({ kind: "steps", steps: [item.step] });
  }
  return all;
}

/** "3 min", "1 h 20 min": how long, for a glance. */
export function lasted(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** The last part of a folder's path, which is what people call a project. */
export const projectName = (folder: string) => folder.replaceAll("\\", "/").replace(/\/+$/, "").split("/").pop() || folder;

/** How a finished piece of work ended, in a word or two. */
export function ending(status: string | undefined): string {
  if (!status) return "Waiting for you";
  if (status === "done" || status === "completed") return "Finished";
  if (status === "aborted" || status === "stopped") return "Stopped";
  if (status === "error" || status === "failed") return "Stopped on a problem";
  if (status === "budget") return "Stopped at the spending cap";
  return "Finished";
}
