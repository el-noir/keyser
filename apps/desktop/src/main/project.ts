// Everything that runs for one opened folder. Closing the window, or opening another folder in it, ends all of it.
import { realpath, stat } from "node:fs/promises";
import type { Events } from "@shared/api.ts";
import type { AccountEvent, AccountMethods, ChatMethods } from "@protocol/messages.ts";
import { Engine } from "./engine.ts";
import { Watcher } from "./files.ts";
import { Pages } from "./pages.ts";
import { Terminals } from "./terminals.ts";

export type Tell = <K extends keyof Events>(event: K, value: Events[K]) => void;

export class Project {
  readonly terminals: Terminals;
  readonly watcher: Watcher;
  /** The web pages the agents of this project's chats work in. */
  readonly pages: Pages;
  #account: Engine<AccountEvent> | undefined;
  #chats = new Map<string, Engine>();
  #working = new Set<string>();
  #count = 0;

  static async open(folder: string, tell: Tell): Promise<Project> {
    const root = await realpath(folder).catch(() => undefined);
    if (!root || !(await stat(root)).isDirectory()) throw new Error(`The folder ${folder} is not there any more.`);
    return new Project(root, tell);
  }

  private constructor(readonly root: string, private tell: Tell) {
    this.terminals = new Terminals(root, (id, data) => tell("terminal", { id, data }), (id, code) => tell("terminalEnd", { id, code }));
    this.watcher = new Watcher(root, (folders) => tell("disk", { folders }));
    this.pages = new Pages(tell, (chat, method, params) => void this.#chats.get(chat)?.call(method, params).catch(() => {}));
  }

  /** Chats where the agent is busy right now. */
  get working(): number {
    return this.#working.size;
  }

  account(method: keyof AccountMethods, params: unknown): Promise<unknown> {
    this.#account ??= new Engine<AccountEvent>(["account"], this.root, (event) => {
      if (event.type === "failed") this.#account = undefined;
      else this.tell("account", { event });
    });
    return this.#account.call(method, params);
  }

  openChat(session?: string): string {
    if (session !== undefined && !/^[\w.-]+$/.test(session)) throw new Error("That conversation has a name that cannot be opened.");
    const chat = `chat-${++this.#count}`;
    this.#chats.set(chat, new Engine(["chat", "--cwd", this.root, "--browser-panel", ...(session ? ["--session", session] : [])], this.root, (event) => {
      // The agent's browser works in this window's Browser panel. Its commands stop here and never reach the page of the app itself.
      if (event.type === "page") return this.pages.handle(chat, event);
      if (event.type === "working") this.#working.add(chat);
      if (event.type === "idle" || event.type === "failed") this.#working.delete(chat);
      this.tell("chat", { chat, event });
    }));
    return chat;
  }

  callChat(chat: string, method: keyof ChatMethods, params: unknown): Promise<unknown> {
    const engine = this.#chats.get(chat);
    if (!engine) throw new Error("This conversation is closed.");
    return engine.call(method, params);
  }

  closeChat(chat: string) {
    this.pages.drop(chat);
    this.#chats.get(chat)?.close();
    this.#chats.delete(chat);
    this.#working.delete(chat);
  }

  close() {
    this.watcher.close();
    this.terminals.closeAll();
    this.pages.close();
    this.#account?.close();
    for (const chat of [...this.#chats.keys()]) this.closeChat(chat);
  }
}
