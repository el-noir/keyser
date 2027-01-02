// Keeps one conversation on disk while it goes on, for every way of showing it: what it is called, what the person
// typed, and the moment another window turns out to be writing to the same one.
import { dirname } from "node:path";
import { INIT_PROMPT } from "../commands/init.ts";
import { typedBefore } from "../serve/transcript.ts";
import type { Session } from "./open.ts";
import { newSessionId, saveSession, titleOf, type SavedSession } from "./store.ts";

/** What the person has typed so far in a saved conversation, also where it was saved without a record of that. */
const recorded = (saved?: Pick<SavedSession, "said" | "messages" | "title">): string[] => (saved ? [...(saved.said ?? typedBefore(saved.messages, saved.title))] : []);

/** After a save that failed, the steps in between do not try again sooner than this. */
const RETRY_MS = 10_000;

/** Why it could not be saved, in words that end a sentence. */
function reason(e: unknown): string {
  const { code, message, path } = e as NodeJS.ErrnoException;
  if (code === "ENOSPC" || code === "EDQUOT") return "the disk is full";
  if (code === "EROFS" || code === "EACCES" || code === "EPERM") return `keyser may not write${path ? ` in ${dirname(path)}` : " in its own folder"}`;
  return message ?? String(e);
}

export class Keeper {
  /** The id the conversation is saved under now. */
  id: string;
  title: string;
  /** Everything the person typed in this conversation, in order. */
  said: string[];
  private failed: { at: number; why: Error } | undefined;
  /** What the conversation was called from which this one went back. */
  private origin = "";

  constructor(private session: Session) {
    this.id = session.id;
    this.title = session.resumed?.title ?? "";
    this.said = recorded(session.resumed);
  }

  /** From here on another conversation is kept: a saved one, or a new one under `id`. */
  turnTo(id: string, saved?: SavedSession): void {
    this.id = id;
    this.title = saved?.title ?? "";
    this.said = recorded(saved);
  }

  /**
   * After going back to an earlier message. What was left stays saved under its own id, and what is there now is a
   * conversation of its own that the next message names. It is saved at once: the window may close before that message.
   */
  turnBack(): void {
    // Going back twice without a word in between is still the same one.
    if (this.title) {
      const next = newSessionId();
      this.session.moveHistory(this.id, next);
      this.id = next;
      this.origin = this.title;
      this.title = "";
    }
    if (!this.session.agent.messages.length) return;
    try {
      this.write(false, this.origin);
    } catch {
      // The save with the next message says so.
    }
  }

  /**
   * Saves the conversation as it stands. `text` is the message that started the work. With `working` that work is
   * still going on: only what is new is written, and if nothing more is ever heard the work counts as cut off.
   * Throws when it could not be saved, with the reason in words for the person.
   */
  save(text: string, working = false): void {
    this.title ||= titleOf(text === INIT_PROMPT ? "Write AGENTS.md" : text);
    if (!this.said.includes(text)) this.said.push(text);
    if (working && this.failed && Date.now() - this.failed.at < RETRY_MS) throw this.failed.why;
    try {
      if (this.write(working) === "taken") {
        const next = newSessionId();
        this.session.moveHistory(this.id, next);
        this.id = next;
        if (!this.title.endsWith(" (copy)")) this.title += " (copy)";
        this.write(working);
        this.session.ui.onNotice?.("This conversation was carried on in another window too. This window now keeps its own copy of it, so nothing is lost in either one.");
      }
      this.failed = undefined;
    } catch (e) {
      const why = new Error(reason(e));
      this.failed = { at: Date.now(), why };
      throw why;
    }
  }

  private write(working: boolean, title = this.title): "saved" | "taken" {
    const { session, id, said } = this;
    return saveSession({ id, cwd: session.cwd, model: session.model, updated: new Date().toISOString(), title, messages: session.agent.messages, said, ...(session.private ? { private: true } : {}) }, process.env, { working });
  }
}

/**
 * Keeps a conversation that has no screen of its own, line by line or a single task: it is saved when a message is
 * sent and after every step. The work goes on when that fails, and the person is told once.
 */
export class Saver {
  /** The message that is being worked on. */
  task = "";
  /** Why the last save failed, until one succeeds. */
  unsaved = "";

  constructor(private session: Session, readonly kept = new Keeper(session)) {
    const { onToolCall, onToolResult } = session.ui;
    session.ui.onToolCall = (name, input) => {
      onToolCall(name, input);
      this.save(true);
    };
    session.ui.onToolResult = (result) => {
      onToolResult(result);
      this.save(true);
    };
  }

  /** Saves the conversation as it stands. `working` means the message is not finished, so if nothing more comes it was cut off. */
  save(working: boolean): void {
    const say = (text: string) => process.stderr.write(`keyser: ${text}\n`);
    try {
      this.kept.save(this.task, working);
      if (this.unsaved) say("this conversation is being saved again.");
      this.unsaved = "";
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      if (!this.unsaved) {
        this.session.endLine();
        say(`this conversation is not being saved: ${why}. The work goes on, and saving is tried again as it does.`);
      }
      this.unsaved = why;
    }
  }
}
