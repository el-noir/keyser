// `keyser serve hub`: keeps conversations running for as long as the hub runs, whoever is looking. Each conversation is
// a `keyser serve chat` program of its own, as before. The hub stands between those programs and any number of
// screens: it remembers what each conversation has come to, so a screen that arrives late sees all of it, and it says
// which conversations are working or waiting on a question.
//
// A screen is anything that can take a line and send one. The desktop app is the first, over standard input and
// output. Another kind of screen is added by calling `connect` with its own way of sending.
import { existsSync, statSync } from "node:fs";
import { lineReader, toLine } from "@agent-harness/protocol/lines.ts";
import { emptyMirror, fold, snapshot, type HubEvent, type HubMethods, type LiveChat, type Mirror } from "@agent-harness/protocol/hub.ts";
import type { ChatEvent, FromEngine, Reply, Request } from "@agent-harness/protocol/messages.ts";
import type { PhoneAction, PhoneState } from "@agent-harness/protocol/phone.ts";
import { selfCommand } from "@agent-harness/security/bridge.ts";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import { PhoneDoor } from "./phone.ts";

/** What a screen is sent: the answer to one of its requests, or something that happened. */
export type FromHub = Reply | { event: HubEvent };

export interface Screen {
  /** Takes one request from the screen. Its answer comes through the screen's own `send`. */
  request: (request: Request) => Promise<void>;
  /** The screen is gone. What it watched runs on. */
  leave: () => void;
}

interface Running {
  chat: string;
  folder: string;
  /** The saved conversation it was opened for, until the program says its own id. */
  session: string;
  mirror: Mirror;
  watchers: Set<(message: FromHub) => void>;
  call: (method: string, params: unknown) => Promise<unknown>;
  /** Lets it save and stop. Resolves when the program has ended. */
  end: () => Promise<void>;
}

/** Starts one `keyser serve chat` and speaks its lines. Separate from the hub so a test can put something else here. */
export type StartChat = (args: string[], folder: string, onEvent: (event: ChatEvent) => void) => Pick<Running, "call" | "end">;

const startProgram: StartChat = (args, folder, onEvent) => {
  const child = Bun.spawn([...selfCommand(), "serve", "chat", ...args], { cwd: folder, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (e: Error) => void }>();
  let count = 0;
  let log = "";
  let told = false;
  let ending = false;
  let ended = false;
  const read = lineReader<FromEngine>((message) => {
    if ("event" in message) {
      if (message.event.type === "failed") told = true;
      return onEvent(message.event as ChatEvent);
    }
    const call = waiting.get(message.id);
    waiting.delete(message.id);
    if ("error" in message) call?.reject(new Error(message.error));
    else call?.resolve(message.result);
  }, (line) => (log = (log + line + "\n").slice(-2000)));
  const pump = async (stream: ReadableStream<Uint8Array>, use: (text: string) => void) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) use(decoder.decode(chunk, { stream: true }));
  };
  const done = Promise.all([pump(child.stdout, read), pump(child.stderr, (text) => (log = (log + text).slice(-2000))), child.exited]).catch(() => {}).then(() => {
    ended = true;
    const code = child.exitCode;
    const why = `The Keyser engine stopped${code ? ` (code ${code})` : ""}.${log.trim() ? ` It said: ${log.trim().split("\n").slice(-3).join(" ")}` : ""}`;
    for (const { reject } of waiting.values()) reject(new Error(why));
    waiting.clear();
    // Its own account of why it cannot go on is the one to show, not the bare fact that it then stopped.
    if (!ending && !told) onEvent({ type: "failed", message: why });
  });
  return {
    call: (method, params) => {
      if (ended) return Promise.reject(new Error("The Keyser engine is not running."));
      return new Promise((resolve, reject) => {
        const id = ++count;
        waiting.set(id, { resolve, reject });
        try {
          child.stdin.write(toLine({ id, method, params }));
          child.stdin.flush();
        } catch {
          // It has just ended. The end itself rejects what is waiting.
        }
      });
    },
    end: () => {
      if (!ending && !ended) {
        ending = true;
        try {
          child.stdin.end();
        } catch {
          // Already closed.
        }
        // Closing its input asks it to save and stop. One that does not is ended.
        const timer = setTimeout(() => child.kill(), 3000);
        void done.then(() => clearTimeout(timer));
      }
      return done;
    },
  };
};

export class Hub {
  #chats = new Map<string, Running>();
  #screens = new Set<(message: FromHub) => void>();
  /** Conversations that were closed and are still saving. */
  #ending = new Set<Promise<void>>();
  #count = 0;
  #said = "";
  /** Where phones come in, when this hub has such a door. The desktop app steers it through the `phone` method. */
  phones: { act: (action: PhoneAction) => PhoneState } | undefined;

  constructor(private start: StartChat = startProgram) {}

  live(): LiveChat[] {
    return [...this.#chats.values()].map(({ chat, folder, session, mirror, watchers }) => {
      const ask = mirror.asks[0];
      return {
        chat, folder, session: mirror.state?.id ?? session, title: mirror.state?.title ?? "", since: mirror.since, watchers: watchers.size,
        ...(mirror.ended !== null ? { ended: mirror.ended } : {}),
        ...(ask ? { ask: { kind: ask.kind, title: ask.title, body: ask.body.split("\n")[0]!.slice(0, 200) } } : {}),
      };
    });
  }

  /** Tells every screen the list of conversations, when something in it is different from what was last said. */
  #tell() {
    const chats = this.live();
    const now = JSON.stringify(chats);
    if (now === this.#said) return;
    this.#said = now;
    for (const send of this.#screens) send({ event: { type: "live", chats } });
  }

  /** Tells every screen something that is not about one conversation. */
  tell(event: HubEvent) {
    for (const send of this.#screens) send({ event });
  }

  #open(folder: string, session: string | undefined, browserPanel: boolean): Running {
    if (typeof folder !== "string" || !existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`The folder ${folder} is not there.`);
    if (session !== undefined && !/^[\w.-]+$/.test(session)) throw new Error("That conversation has a name that cannot be opened.");
    // One saved conversation is one program, however many screens ask for it. Two would each save over the other.
    const there = session ? [...this.#chats.values()].find((c) => c.folder === folder && (c.mirror.state?.id ?? c.session) === session && c.mirror.failed === null) : undefined;
    if (there) return there;
    const chat = `chat-${++this.#count}`;
    const running: Running = {
      chat, folder, session: session ?? "", mirror: emptyMirror(), watchers: new Set(),
      ...this.start(["--cwd", folder, ...(session ? ["--session", session] : []), ...(browserPanel ? ["--browser-panel"] : [])], folder, (event) => {
        running.mirror = fold(running.mirror, event);
        for (const send of running.watchers) send({ event: { type: "chat", chat, event } });
        if (event.type !== "delta" && event.type !== "activity" && event.type !== "step") this.#tell();
      }),
    };
    this.#chats.set(chat, running);
    return running;
  }

  #chat(chat: string): Running {
    const running = this.#chats.get(chat);
    if (!running) throw new Error("This conversation is closed.");
    return running;
  }

  connect(send: (message: FromHub) => void): Screen {
    this.#screens.add(send);
    const watch = (running: Running) => {
      if (running.watchers.has(send)) return;
      running.watchers.add(send);
      for (const event of snapshot(running.mirror)) send({ event: { type: "chat", chat: running.chat, event } });
    };
    const handlers: { [K in keyof HubMethods]: (params: HubMethods[K]["params"]) => Promise<HubMethods[K]["result"]> | HubMethods[K]["result"] } = {
      open: ({ folder, session, browserPanel }) => {
        const running = this.#open(folder, session, browserPanel === true);
        watch(running);
        this.#tell();
        return running.chat;
      },
      attach: ({ chat }) => {
        watch(this.#chat(chat));
        this.#tell();
        return null;
      },
      detach: ({ chat }) => {
        this.#chats.get(chat)?.watchers.delete(send);
        this.#tell();
        return null;
      },
      call: ({ chat, method, params }) => this.#chat(chat).call(String(method), params),
      close: async ({ chat }) => {
        const running = this.#chats.get(chat);
        if (!running) return null;
        this.#chats.delete(chat);
        this.#tell();
        const ending = running.end();
        this.#ending.add(ending);
        await ending;
        this.#ending.delete(ending);
        return null;
      },
      live: () => this.live(),
      phone: (action) => {
        if (!this.phones) throw new Error("This version of keyser cannot be used from a phone.");
        return this.phones.act(action);
      },
    };
    return {
      request: async ({ id, method, params }) => {
        try {
          const handler = Object.hasOwn(handlers, method) ? (handlers as Record<string, (p: unknown) => unknown>)[method] : undefined;
          if (!handler) throw new Error(`This version of keyser does not know "${method}".`);
          send({ id, result: (await handler(params ?? {})) ?? null });
        } catch (e) {
          send({ id, error: e instanceof Error ? e.message : String(e) });
        }
      },
      leave: () => {
        this.#screens.delete(send);
        for (const running of this.#chats.values()) running.watchers.delete(send);
        this.#tell();
      },
    };
  }

  /** Ends every conversation, each saving first. */
  async close() {
    const all = [...this.#chats.values()];
    this.#chats.clear();
    await Promise.all([...all.map((c) => c.end()), ...this.#ending]);
  }
}

/** The hub for one app: the app is the first screen, on standard input and output, and the hub ends when the app does. */
export async function serveHub(version: string): Promise<number> {
  const write = process.stdout.write.bind(process.stdout);
  // Anything else that prints would break the line format, so it goes where the app keeps its log.
  process.stdout.write = ((text: string | Uint8Array) => process.stderr.write(text)) as typeof process.stdout.write;
  const hub = new Hub();
  const screen = hub.connect((message) => void write(toLine(message)));
  const door = new PhoneDoor(hub, homeDir(), version, (state) => hub.tell({ type: "phone", state }));
  hub.phones = door;
  const read = lineReader<Request>((request) => void screen.request(request));
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => read(String(chunk)));
  await new Promise<void>((resolve) => {
    process.stdin.once("end", resolve);
    process.stdin.once("close", resolve);
  });
  screen.leave();
  door.close();
  await hub.close();
  return 0;
}
