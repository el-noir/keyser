// One page the agent drives with the commands of the DevTools protocol. The page may live in a browser keyser started
// for itself, which nobody sees, or in the program that shows the session, where a person watches and can use it too.
import { launchBrowser, type LaunchOptions } from "./cdp.ts";

export type PageListener = (method: string, params: Record<string, unknown>) => void;

export interface PageLink {
  /** True when a person sees the page and can use it themselves. */
  shown: boolean;
  send(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
  on(listener: PageListener): () => void;
  /** Brings the page in front of the person, where there is one to bring. */
  show?(): Promise<void>;
  /** Lets go of the page. A browser keyser started is stopped; a page a person sees stays where it is. */
  close(): Promise<void>;
  /** The same, without waiting. Safe while the process is ending. */
  kill(): void;
}

/** Whoever shows the session and has a page of its own to offer. */
export interface PageHost {
  /** The page, or undefined when there is none to be had right now, and then keyser uses a browser of its own. */
  connect(): Promise<PageLink | undefined>;
}

/** A page in the Chrome or Edge on this machine, started without a window and with an empty profile. */
export async function ownPage(opts: LaunchOptions = {}): Promise<PageLink> {
  const browser = await launchBrowser(opts);
  try {
    const { cdp } = browser;
    const { targetId } = (await cdp.send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
    const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
    return {
      shown: false,
      send: (method, params = {}, timeoutMs) => cdp.send(method, params, sessionId, timeoutMs),
      on: (listener) => cdp.on((method, params, from) => { if (from === sessionId) listener(method, params); }),
      close: browser.close,
      kill: browser.kill,
    };
  } catch (err) {
    await browser.close();
    throw err;
  }
}
