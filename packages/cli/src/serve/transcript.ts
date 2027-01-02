// Turns a saved conversation back into what the person saw: their own words, the agent's, and one line per step.
import type { Item, Step } from "@agent-harness/protocol/messages.ts";
import type { Message, ToolResult } from "@agent-harness/core/types.ts";
import { callParts, diffLines } from "@agent-harness/tui/components/toolcard.ts";

/** Most characters of one step's output that are sent to an app. The whole of it stays in the trace. */
const MAX_OUTPUT = 20_000;
/** Most steps of a reopened conversation that come with their pictures. */
const MAX_PICTURES = 12;
/** What a step holds that the person turned down with words of their own. */
const INSTEAD = /^The user declined this call, so it was not run\. The user said: ([\s\S]+)$/;
/** Most lines of one change. */
const MAX_DIFF = 400;

export const clip = (text: string) => (text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… ${text.length - MAX_OUTPUT} more characters` : text);

export function stepFor(n: number, name: string, input: Record<string, unknown>): Step {
  const [verb, what] = callParts(name, input);
  const diff = diffLines(name, input);
  return {
    n, tool: name, verb, what, state: "running",
    ...(typeof input.path === "string" && ["read", "write", "edit"].includes(name) ? { path: input.path } : {}),
    ...(diff.length ? { diff: diff.slice(0, MAX_DIFF) } : {}),
  };
}

export const finish = (step: Step, result: ToolResult): Step => ({ ...step, state: result.isError ? "failed" : "ok", output: clip(result.output), ...((result.images ?? result.shown)?.length ? { pictures: (result.images ?? result.shown)!.map(({ mime, data }) => ({ mime, data })) } : {}) });

/** What the person typed inside a message, which may carry the project's instructions or keyser's notes in front. */
function typedIn(text: string, said: string[] | undefined, title: string): string | undefined {
  if (said) return said.filter((s) => text === s || text.endsWith(`\n\n${s}`)).sort((a, b) => b.length - a.length)[0];
  // Conversations saved before this was recorded: the title is the start of the first message.
  const start = title.replace(/…$/, "");
  const at = start ? text.lastIndexOf(start) : -1;
  if (at > 0 && text.slice(0, at).endsWith("\n\n")) return text.slice(at);
  return text.startsWith("<project-instructions") ? undefined : text;
}

/**
 * What the person typed in a conversation that was saved without a record of it. Whoever carries such a conversation on
 * starts its record with this, or everything said before would count as keyser's own notes and not be shown.
 */
export const typedBefore = (messages: Message[], title: string): string[] =>
  messages.flatMap((m) => (m.role === "user" ? [typedIn(m.text, undefined, title)] : [])).filter((text): text is string => Boolean(text));

export function transcript(messages: Message[], said: string[] | undefined, title: string): Item[] {
  const items: Item[] = [];
  const open = new Map<string, Extract<Item, { kind: "step" }>>();
  let n = 0;
  for (const m of messages) {
    if (m.role === "user") {
      const text = typedIn(m.text, said, title);
      if (text) items.push({ kind: "user", text });
    } else if (m.role === "assistant") {
      if (m.text.trim()) items.push({ kind: "text", text: m.text });
      for (const call of m.toolCalls) {
        // Negative, so a step of a saved conversation is never mistaken for one of the work that follows.
        const item: Extract<Item, { kind: "step" }> = { kind: "step", step: stepFor(--n, call.name, call.input) };
        open.set(call.id, item);
        items.push(item);
      }
    } else {
      for (const result of m.results) {
        const item = open.get(result.id);
        if (item) item.step = finish(item.step, result);
        const words = result.isError ? INSTEAD.exec(result.output)?.[1] : undefined;
        if (words && (!said || said.includes(words))) items.push({ kind: "user", text: words });
      }
    }
  }
  for (const item of open.values()) if (item.step.state === "running") item.step.state = "failed";
  // A long conversation can hold many pictures. Only the newest are sent again when it is reopened.
  const withPictures = items.filter((i) => i.kind === "step" && i.step.pictures);
  for (const item of withPictures.slice(0, -MAX_PICTURES)) if (item.kind === "step") delete item.step.pictures;
  return items;
}
