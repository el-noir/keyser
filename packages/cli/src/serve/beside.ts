// What is kept beside a saved conversation for an app that shows it. Neither is needed to carry the conversation on,
// so a file here that cannot be written or read is never a reason to stop.
//   <id>.writing   the answer being written right now, which joins the conversation only once it is whole. Left behind
//                  when the program was lost in the middle of it
//   <id>.earlier   what was said and done before the conversation was summarised to make room. The model has its notes
//                  of that; the person still wants to read it
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeWhole } from "@agent-harness/core/write.ts";
import type { Item } from "@agent-harness/protocol/messages.ts";
import type { Message } from "@agent-harness/core/types.ts";
import { sessionsDir } from "../session/store.ts";

const file = (cwd: string, id: string, kind: "writing" | "earlier") => join(sessionsDir(cwd), `${id}.${kind}`);

const quietly = <T>(act: () => T): T | undefined => {
  try {
    return act();
  } catch {
    return undefined;
  }
};

/** `at` is how long the conversation was when the answer was begun, which tells whether it belongs to what was saved. */
export function keepWriting(cwd: string, id: string, at: number, text: string): void {
  quietly(() => {
    const path = file(cwd, id, "writing");
    if (!text.trim()) return rmSync(path, { force: true });
    mkdirSync(sessionsDir(cwd), { recursive: true, mode: 0o700 });
    writeWhole(path, JSON.stringify({ at, text }), 0o600);
  });
}

/**
 * The unfinished answer that was left behind, if there is one, and how many messages came before it. After it there can
 * only be what the person typed while it was written. It stays there until the conversation is saved with it, or with
 * what came after it: someone may only look, and close the conversation again.
 */
export function leftWriting(cwd: string, id: string, messages: Message[]): { at: number; text: string } | undefined {
  return quietly(() => {
    const path = file(cwd, id, "writing");
    if (!existsSync(path)) return undefined;
    const left = JSON.parse(readFileSync(path, "utf8")) as { at?: number; text?: string };
    const { at = -1, text } = left;
    const fits = at > 0 && at <= messages.length && messages[at - 1]!.role !== "assistant" && messages.slice(at).every((m) => m.role === "user");
    if (fits && typeof text === "string" && text.trim()) return { at, text: text.trimEnd() };
    rmSync(path, { force: true });
    return undefined;
  });
}

export function keepEarlier(cwd: string, id: string, items: Item[]): void {
  // One line each, so that a line cut off by a crash costs that one and not the rest.
  quietly(() => items.length && appendFileSync(file(cwd, id, "earlier"), items.map((item) => `${JSON.stringify(item)}\n`).join(""), { mode: 0o600 }));
}

export function earlier(cwd: string, id: string): Item[] {
  const text = quietly(() => readFileSync(file(cwd, id, "earlier"), "utf8"));
  return (text ?? "").split("\n").flatMap((line) => (line && quietly(() => JSON.parse(line) as Item)) || []);
}

/** Going back to an earlier message makes a new conversation that shares its start with the old one. */
export function shareEarlier(cwd: string, from: string, to: string): void {
  if (from !== to) quietly(() => copyFileSync(file(cwd, from, "earlier"), file(cwd, to, "earlier")));
}
