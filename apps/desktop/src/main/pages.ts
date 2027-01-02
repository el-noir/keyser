// The web pages the agent works in. Each chat that uses its browser gets a page in the Browser panel, and the agent's
// commands for it are passed to that page and nowhere else. The person sees everything that happens there.
import { session, webContents, type WebContents } from "electron";
import type { ChatMethods, PageRequest } from "@protocol/messages.ts";
import type { Events } from "@shared/api.ts";

/** Pages the agent uses keep their own sign-ins, apart from the pages a person opens for themselves. */
export const AGENT_PARTITION = "persist:agent";
/** How long the window has to put a page up. The engine gives up a little later and uses a browser of its own. */
const SHOW_MS = 12_000;
/** What a page reports by itself that the agent's browser tool listens for. */
const HEARD = new Set(["Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Log.entryAdded", "Page.javascriptDialogOpening", "Page.loadEventFired"]);

const CRASHED = "The page crashed while this was done, and was loaded again. Use action \"read\" to see it as it is now.";
const CLOSED = 'The page in the Browser panel was closed. Action "open" opens it again.';

type Tell = <K extends keyof Events>(event: K, value: Events[K]) => void;
type Call = (chat: string, method: keyof ChatMethods, params: unknown) => void;

export class Pages {
  #pages = new Map<string, WebContents>();
  #waiting = new Map<string, { done: (error?: string) => void; timer: ReturnType<typeof setTimeout> }>();

  /** Commands a page has not answered yet, and how to answer for it. */
  #inHand = new Set<{ page: WebContents; fail: (why: string) => void }>();

  /** `call` reaches the program behind a chat. */
  constructor(private tell: Tell, private call: Call) {}

  /** One request from a chat's agent. Every request is answered, so the agent never waits on a page that is gone. */
  handle(chat: string, request: PageRequest) {
    const answer = (result?: Record<string, unknown>, error?: string) => this.call(chat, "pageReply", { id: request.id, ...(error === undefined ? { result: result ?? {} } : { error }) });
    const held = this.#pages.get(chat);
    const page = held && !held.isDestroyed() && held.debugger.isAttached() ? held : undefined;
    if (request.do === "show") {
      // The window opens the page, or brings it to the front, and says so with `ready`.
      this.tell("agentPage", { chat, show: true });
      if (page) return answer();
      this.#waiting.get(chat)?.done("The Browser panel was asked for again.");
      const timer = setTimeout(() => this.#waiting.get(chat)?.done("The Browser panel did not open in time."), SHOW_MS);
      this.#waiting.set(chat, { timer, done: (error) => {
        clearTimeout(timer);
        this.#waiting.delete(chat);
        // `fresh` tells the agent's side that this page has not been set up to report its console yet.
        answer({ fresh: true }, error);
      } });
    } else if (request.do === "close") {
      this.#release(chat);
      answer();
    } else if (!page) {
      answer(undefined, CLOSED);
    } else {
      const one = { page, fail: (why: string) => void (this.#inHand.delete(one) && answer(undefined, why)) };
      const failed = (e: unknown) => one.fail(page.isDestroyed() || !page.debugger.isAttached() ? CLOSED : e instanceof Error ? e.message : String(e));
      this.#inHand.add(one);
      try {
        page.debugger.sendCommand(request.method, request.params).then((result) => this.#inHand.delete(one) && answer(result as Record<string, unknown>), failed);
      } catch (e) {
        failed(e);
      }
    }
  }

  /** The window says which of its web pages is the one for this chat. Only a page of this window's own, in the agent's partition, is taken. */
  ready(chat: string, id: number, window: WebContents) {
    const page = webContents.fromId(id);
    if (!page || page.isDestroyed() || page.hostWebContents !== window || page.getType() !== "webview" || page.session !== session.fromPartition(AGENT_PARTITION)) throw new Error("That is not a page the agent may use.");
    if (this.#pages.get(chat) === page) return this.#waiting.get(chat)?.done();
    this.#release(chat);
    for (const [other, its] of this.#pages) if (its === page) this.#release(other);
    try {
      page.debugger.attach("1.3");
    } catch (e) {
      throw new Error(`The page could not be handed to the agent: ${e instanceof Error ? e.message : String(e)}`);
    }
    // The agent goes on working when the window is behind others or hidden.
    page.setBackgroundThrottling(false);
    this.#pages.set(chat, page);
    const gone = () => {
      if (this.#pages.get(chat) !== page) return;
      this.#pages.delete(chat);
      this.tell("agentPage", { chat, show: false });
    };
    page.debugger.on("message", (_, method: string, params: Record<string, unknown>) => {
      if (this.#pages.get(chat) === page && HEARD.has(method)) this.call(chat, "pageEvent", { method, params });
    });
    // Nothing else says so, and what was asked of it would be waited for until the agent gives up.
    const crashed = () => this.#inHand.forEach((one) => one.page === page && one.fail(CRASHED));
    page.on("render-process-gone", crashed);
    page.debugger.once("detach", () => page.off("render-process-gone", crashed));
    page.debugger.once("detach", gone);
    page.once("destroyed", gone);
    this.#waiting.get(chat)?.done();
  }

  #release(chat: string) {
    const page = this.#pages.get(chat);
    this.#pages.delete(chat);
    if (!page || page.isDestroyed()) return;
    page.debugger.removeAllListeners("message");
    try {
      page.debugger.detach();
    } catch {
      // Already let go.
    }
  }

  /** The chat is closed. Its page stays open for the person. */
  drop(chat: string) {
    this.#waiting.get(chat)?.done("The conversation was closed.");
    this.#release(chat);
  }

  close() {
    for (const chat of [...this.#pages.keys(), ...this.#waiting.keys()]) this.drop(chat);
  }
}
