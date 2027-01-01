// The app's side of the agent's browser: a page in the app's Browser panel, which the person watches and can use.
// The agent's commands for it travel to the app as `page` events, and the app's answers come back as requests.
import { CdpError } from "@agent-harness/browser/cdp.ts";
import type { PageHost, PageLink, PageListener } from "@agent-harness/browser/page.ts";
import type { ChatEvent, ChatMethods, PageRequest } from "@agent-harness/protocol/messages.ts";
import type { Params } from "@agent-harness/protocol/messages.ts";

/** How long the app has to put the page on the screen. Past that the agent uses a browser of its own. */
const SHOW_MS = 15_000;
const COMMAND_MS = 30_000;

type Ask = PageRequest extends infer R ? (R extends { id: number } ? Omit<R, "id"> : never) : never;

export interface AppPage extends PageHost {
  reply: (answer: Params<ChatMethods, "pageReply">) => void;
  event: (event: Params<ChatMethods, "pageEvent">) => void;
  /** The app closed its end: nothing that is still waiting will be answered. */
  end: () => void;
}

export function appPage(emit: (event: ChatEvent) => void): AppPage {
  const waiting = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const listeners = new Set<PageListener>();
  let count = 0;
  let ended = false;

  const ask = (request: Ask, timeoutMs: number): Promise<Record<string, unknown>> => {
    if (ended) return Promise.reject(new CdpError("The app that shows the browser closed."));
    const id = ++count;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new CdpError(request.do === "command" ? `The browser did not answer ${request.method} within ${timeoutMs / 1000} seconds.` : "The app did not show its browser in time."));
      }, timeoutMs);
      waiting.set(id, { resolve, reject, timer });
      emit({ type: "page", id, ...request } as ChatEvent);
    });
  };

  const link: PageLink = {
    shown: true,
    send: (method, params = {}, timeoutMs = COMMAND_MS) => ask({ do: "command", method, params }, timeoutMs),
    on: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    show: async () => {
      // A page the app has only now put up reports nothing until it is asked to.
      const { fresh } = await ask({ do: "show" }, SHOW_MS);
      if (!fresh) return;
      for (const domain of ["Page", "Runtime", "Log"]) await ask({ do: "command", method: `${domain}.enable`, params: {} }, COMMAND_MS);
      // The person may be typing somewhere else in the app. The page still takes what the agent types, as if it had the focus.
      await ask({ do: "command", method: "Emulation.setFocusEmulationEnabled", params: { enabled: true } }, COMMAND_MS).catch(() => {});
    },
    close: async () => void (await ask({ do: "close" }, COMMAND_MS).catch(() => {})),
    kill: () => {
      if (!ended) emit({ type: "page", id: ++count, do: "close" });
    },
  };

  return {
    connect: async () => {
      listeners.clear();
      await link.show!();
      return link;
    },
    reply: ({ id, result, error }) => {
      const call = waiting.get(id);
      if (!call) return;
      waiting.delete(id);
      clearTimeout(call.timer);
      // The words "closed" and "connection" tell the tool that the page is gone, so the next call asks for a new one.
      if (error !== undefined) call.reject(new CdpError(error));
      else call.resolve(result ?? {});
    },
    event: ({ method, params }) => {
      for (const listener of listeners) listener(method, params ?? {});
    },
    end: () => {
      ended = true;
      for (const call of waiting.values()) {
        clearTimeout(call.timer);
        call.reject(new CdpError("The app that shows the browser closed."));
      }
      waiting.clear();
    },
  };
}
