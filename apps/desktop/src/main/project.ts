// Everything that runs for one opened folder. Closing the window for good, or opening another folder in it, ends all
// of it. A window that is only hidden keeps its project, so the agent can go on working in it.
import { realpath, stat } from "node:fs/promises";
import type { Events } from "@shared/api.ts";
import type { AccountEvent, AccountMethods, ChatEvent, ChatMethods } from "@protocol/messages.ts";
import { Engine } from "./engine.ts";
import { Watcher } from "./files.ts";
import * as hub from "./hub.ts";
import { Pages } from "./pages.ts";
import { Terminals } from "./terminals.ts";

export type Tell = <K extends keyof Events>(event: K, value: Events[K]) => void;

export class Project {
  readonly terminals: Terminals;
  readonly watcher: Watcher;
  /** The web pages the agents of this project's chats work in. */
  readonly pages: Pages;
  #account: Engine<AccountEvent> | undefined;
  #chats = new Set<string>();
  #closed = false;

  static async open(folder: string, tell: Tell): Promise<Project> {
    const root = await realpath(folder).catch(() => undefined);
    if (!root || !(await stat(root)).isDirectory()) throw new Error(`The folder ${folder} is not there any more.`);
    return new Project(root, tell);
  }

  private constructor(readonly root: string, private tell: Tell) {
    this.terminals = new Terminals(root, (id, data) => tell("terminal", { id, data }), (id, code) => tell("terminalEnd", { id, code }));
    this.watcher = new Watcher(root, (folders) => tell("disk", { folders }));
    this.pages = new Pages(tell, (chat, method, params) => void (this.#chats.has(chat) && hub.callChat(chat, method, params).catch(() => {})));
  }

  /** Chats of this window where the agent is busy right now. */
  get working(): number {
    return hub.working().filter((c) => this.#chats.has(c.chat)).length;
  }

  has(chat: string): boolean {
    return this.#chats.has(chat);
  }

  account(method: keyof AccountMethods, params: unknown): Promise<unknown> {
    this.#account ??= new Engine<AccountEvent>(["account"], this.root, (event) => {
      if (event.type === "failed") this.#account = undefined;
      else this.tell("account", { event });
    });
    return this.#account.call(method, params);
  }

  async openChat(session?: string): Promise<string> {
    if (session !== undefined && !/^[\w.-]+$/.test(session)) throw new Error("That conversation has a name that cannot be opened.");
    const chat = await hub.openChat(this.root, session, (chat, event) => this.#heard(chat, event));
    // The window went away while the conversation was starting.
    if (this.#closed) hub.closeChat(chat);
    else this.#chats.add(chat);
    return chat;
  }

  /** Everything a conversation says passes through here on its way to the window. */
  #heard(chat: string, event: ChatEvent) {
    // The agent's browser works in this window's Browser panel. Its commands stop here and never reach the page of the app itself.
    if (event.type === "page") return this.pages.handle(chat, event);
    this.tell("chat", { chat, event });
  }

  callChat(chat: string, method: keyof ChatMethods, params: unknown): Promise<unknown> {
    if (!this.#chats.has(chat)) throw new Error("This conversation is closed.");
    return hub.callChat(chat, method, params);
  }

  closeChat(chat: string) {
    if (!this.#chats.delete(chat)) return;
    this.pages.drop(chat);
    hub.closeChat(chat);
  }

  /** Stops the work in this window's chats and resolves once it has stopped. */
  stopWork() {
    return hub.stopWork(hub.working().filter((c) => this.#chats.has(c.chat)));
  }

  close() {
    this.#closed = true;
    this.watcher.close();
    this.terminals.closeAll();
    this.pages.close();
    this.#account?.close();
    for (const chat of [...this.#chats]) this.closeChat(chat);
  }
}
