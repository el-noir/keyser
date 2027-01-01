// Compaction: when a conversation nears the model's limit, the earlier part is replaced by a summary the model wrote,
// so a long session carries on instead of ending in an error.
import { NoRoom } from "../providers/room.ts";
import type { Message } from "../types.ts";

export const COMPACT_SYSTEM = "You write hand-over notes for a coding agent. You are given the transcript of its work so far. Another instance of the agent will continue from your notes alone, with none of the transcript.";

export const COMPACT_REQUEST = `Write the hand-over notes now, as plain text with these headings:

1. What the user asked for: every request and correction, in their own words where short.
2. What has been done: files read, created and changed (with paths), commands run and what they showed.
3. What was learned: facts about the code, the build and the tests that took effort to find, including dead ends.
4. State right now: what was in progress at the moment of these notes, and anything failing.
5. Next steps: what remains, in order.

Be specific: exact paths, names, commands and error text. Leave out pleasantries. Do not call tools.`;

/** What the conversation becomes after compaction: one user message holding the notes, and the last request as it was written. */
export const compactedMessage = (notes: string, request = "") => `[The conversation so far was too long to keep, so it was replaced by these notes, written from the full transcript.]\n\n${notes.trim()}\n\n${request ? `The user's last message, word for word:\n\n${cut(request, 8000)}\n\n` : ""}[End of notes. Files may have changed since they were read: read a file again before you edit it. Carry on with the work from where the notes stop; do not start over, and do not ask the user to repeat anything.]`;

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, Math.floor(max * 0.6))}\n[... ${text.length - max} characters left out ...]\n${text.slice(-Math.floor(max * 0.4))}`);

/**
 * The conversation as plain text for the summariser. Tool output is where the bulk is and where the least is lost,
 * so each result is cut short. If the whole is still over `budget` characters, the middle goes: the start holds the
 * task and the end holds the current state.
 */
export function renderTranscript(messages: Message[], budget: number): string {
  const parts: string[] = [];
  for (const m of messages) {
    if (m.role === "user") parts.push(`USER:\n${cut(m.text, 6000)}`);
    else if (m.role === "assistant") {
      const calls = m.toolCalls.map((c) => `CALL ${c.name} ${cut(JSON.stringify(c.input), 600)}`);
      if (m.text.trim() || calls.length) parts.push([`AGENT:`, ...(m.text.trim() ? [cut(m.text, 4000)] : []), ...calls].join("\n"));
    } else {
      for (const r of m.results) parts.push(`RESULT ${r.name}${r.isError ? " (failed)" : ""}:\n${cut(r.output, 1500)}`);
    }
  }
  const all = parts.join("\n\n");
  if (all.length <= budget) return all;
  return `${all.slice(0, Math.floor(budget * 0.25))}\n\n[... the middle of the transcript was left out for length ...]\n\n${all.slice(-Math.floor(budget * 0.75))}`;
}

/** True when a provider's error says the request was longer than the model can read. */
export function isOverflow(err: unknown): boolean {
  if (err instanceof NoRoom) return false;
  const message = err instanceof Error ? err.message : String(err);
  return /prompt is too long|context[ _-]?(length|window|size)|maximum context|too many tokens|exceeds? the (model'?s? )?(maximum|max|limit)|input is too long|request too large|context_length_exceeded|reduce the length/i.test(message);
}
