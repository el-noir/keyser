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
  /** Goes up when the page is loaded again, so that what the page before it asked for is not taken for the new one's. */
  #page = 0;

  static async open(folder: string, tell: Tell): Promise<Project> {
    return new Project(await Project.root(folder), tell);
  }

  /** The folder's own path, whichever way it was written. */
  static async root(folder: string): Promise<string> {
    const root = await realpath(folder).catch(() => undefined);
    if (!root || !(await stat(root)).isDirectory()) throw new Error(`The folder ${folder} is not there any more.`);
    return root;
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
    const page = this.#page;
    const chat = await hub.openChat(this.root, session, (chat, event) => this.#heard(chat, event));
    // The window, or the page in it, went away while the conversation was starting.
    // Work goes on without a page, as it does in begin(): the next page opens the conversation again.
    if (page !== this.#page && !this.#closed && hub.working().some((c) => c.chat === chat)) await hub.leaveChat(chat);
    else if (this.#closed || page !== this.#page) hub.closeChat(chat);
    else this.#chats.add(chat);
    return chat;
  }

  /**
   * The page in this window starts from nothing. It may be the first one, or one that takes the place of a page that
   * crashed or was loaded again. Work that the earlier page watched goes on meanwhile: what is returned here is that, for
   * the new page to open again. What only the earlier page had a use for is ended.
   */
  async begin(): Promise<{ session: string; title: string }[]> {
    this.#page++;
    this.terminals.closeAll();
    this.pages.close();
    const mine = [...this.#chats];
    this.#chats.clear();
    const live = hub.liveChats().filter((c) => mine.includes(c.chat) && c.title && c.session);
    for (const chat of mine) {
      if (live.some((c) => c.chat === chat)) await hub.leaveChat(chat);
      else hub.closeChat(chat);
    }
    return live.map(({ session, title }) => ({ session, title }));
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
