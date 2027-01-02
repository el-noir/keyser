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
import type { ChatEvent, Reply, Request } from "@agent-harness/protocol/messages.ts";
import type { PhoneAction, PhoneState } from "@agent-harness/protocol/phone.ts";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import { PhoneDoor } from "./phone.ts";
import { startProgram, type Program, type StartChat } from "./program.ts";

/** What a screen is sent: the answer to one of its requests, or something that happened. */
export type FromHub = Reply | { event: HubEvent };

export interface Screen {
  /** Takes one request from the screen. Its answer comes through the screen's own `send`. */
  request: (request: Request) => Promise<void>;
  /** The screen is gone. What it watched runs on. */
  leave: () => void;
}

/** How long things may take before the hub steps in, in milliseconds. */
export const LIMITS = {
  /** Work with no sign of life from its program: the person is told. */
  note: 20_000,
  /** The same, and its program is ended. Saving a very large folder before a step can hold a program up for a minute or two. */
  busy: 5 * 60_000,
  /** With no work going on there is little that could take a program this long. */
  idle: 30_000,
  /** From "stop" to hearing that it was understood, and from there to the work having stopped. */
  stop: 8000,
  stopped: 20_000,
  /** A program that stops twice within this time is not started a third time. */
  again: 60_000,
};

interface Running {
  chat: string;
  folder: string;
  /** The saved conversation it was opened for, until the program says its own id. */
  session: string;
  browserPanel: boolean;
  mirror: Mirror;
  watchers: Set<(message: FromHub) => void>;
  program: Program;
  /** When its program was last started again after stopping by itself. */
  again: number;
  /** Why the work in it was cut off, until the program that takes its place is ready. */
  cut: string;
  /** True while the person has been told that it does not answer. */
  silent: boolean;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class Hub {
  #chats = new Map<string, Running>();
  #screens = new Set<(message: FromHub) => void>();
  /** Conversations that were closed and are still saving, by the id they are saved under. */
  #ending = new Map<Promise<void>, string>();
  #count = 0;
  #said = "";
  /** Where phones come in, when this hub has such a door. The desktop app steers it through the `phone` method. */
  phones: { act: (action: PhoneAction) => PhoneState } | undefined;

  constructor(private start: StartChat = startProgram, private limits = LIMITS) {}

  live(): LiveChat[] {
    return [...this.#chats.values()].map(({ chat, folder, session, mirror, watchers, program }) => {
      const ask = mirror.asks[0];
      return {
        chat, folder, session: mirror.state?.id ?? session, title: mirror.state?.title ?? "", since: mirror.since, watchers: watchers.size,
        ...(program.pid ? { pid: program.pid } : {}),
        ...(mirror.state ? { mode: mirror.state.mode } : {}),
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

  async #open(folder: string, session: string | undefined, browserPanel: boolean, cut: string, mode?: string): Promise<Running> {
    if (typeof folder !== "string" || !existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`The folder ${folder} is not there.`);
    if (session !== undefined && !/^[\w.-]+$/.test(session)) throw new Error("That conversation has a name that cannot be opened.");
    // Closed a moment ago, it may still be saving. Opened before that is done, it would come back without its end.
    for (const [done, its] of this.#ending) if (its === session) await done;
    // One saved conversation is one program, however many screens ask for it. Two would each save over the other.
    const there = session ? [...this.#chats.values()].find((c) => c.folder === folder && (c.mirror.state?.id ?? c.session) === session && c.mirror.failed === null) : undefined;
    if (there) return there;
    const chat = `chat-${++this.#count}`;
    const running: Omit<Running, "program"> = { chat, folder, session: session ?? "", browserPanel, mirror: emptyMirror(), watchers: new Set(), again: 0, cut, silent: false };
    const whole = Object.assign(running, { program: this.#launch(running as Running, session, mode) });
    this.#chats.set(chat, whole);
    return whole;
  }

  /** `mode` is when it asks. A conversation that is started again keeps the one it had: the saved one may be another chat's by now. */
  #launch(running: Running, session: string | undefined, mode?: string): Program {
    return this.start(["--cwd", running.folder, ...(session ? ["--session", session] : []), ...(mode ? ["--approvals", mode] : []), ...(running.browserPanel ? ["--browser-panel"] : [])], running.folder, {
      event: (event) => this.#heard(running, event),
      stopped: (why) => this.#stopped(running, why),
      quiet: (ms) => this.#quiet(running, ms),
    });
  }

  /** Takes in what happened in a conversation and passes it to everyone who watches it. */
  #heard(running: Running, event: ChatEvent) {
    // Whoever did these steps is gone and will not say how they ended. They would look as if they still ran.
    if (event.type === "failed") for (const i of running.mirror.items) if (i.kind === "step" && i.step.state === "running") this.#heard(running, { type: "step", step: { ...i.step, state: "failed" } });
    running.mirror = fold(running.mirror, event);
    for (const send of running.watchers) send({ event: { type: "chat", chat: running.chat, event } });
    if (event.type === "ready" && running.cut) {
      const text = `The work was cut off. ${running.cut} Keyser started it again, and everything up to then is kept.`;
      running.cut = "";
      running.mirror = { ...running.mirror, ended: "cut" };
      this.#heard(running, { type: "item", item: { kind: "note", tone: "warning", text } });
    }
    if (event.type === "delta" || event.type === "activity" || event.type === "step") return;
    running.program?.busy(running.mirror.since !== null);
    this.#tell();
  }

  /** A conversation's program is gone without having been asked to go. It is started again from what was saved, once. */
  #stopped(running: Running, why: string) {
    if (this.#chats.get(running.chat) !== running) return;
    const { state, items, since, failed } = running.mirror;
    running.silent = false;
    if (!state || failed !== null || Date.now() - running.again < this.limits.again || !existsSync(running.folder)) return this.#heard(running, { type: "failed", message: why });
    running.again = Date.now();
    if (since !== null) running.cut = why;
    try {
      running.program = this.#launch(running, state.title ? state.id : undefined, state.mode);
    } catch (e) {
      this.#heard(running, { type: "failed", message: e instanceof Error ? e.message : String(e) });
    }
  }

  /** A program that owes an answer does not give one. */
  #quiet(running: Running, ms: number) {
    const { state, since } = running.mirror;
    if (this.#chats.get(running.chat) !== running) return;
    const working = since !== null;
    if (working && (ms >= this.limits.note) !== running.silent) {
      running.silent = ms > 0;
      this.#heard(running, { type: "activity", text: running.silent ? "Keyser is not answering. If this goes on, press Stop to start it again" : "" });
    }
    // Opening a conversation and going back in one may take their time. Hearing of a message may not.
    const long = working || !state || running.program.open().some((method) => !["send", "stop", "answer", "ping"].includes(method));
    if (ms >= (long ? this.limits.busy : this.limits.idle)) running.program.kill("The Keyser engine did not answer for a long time, so it was ended.");
  }

  /** Stops the work in a conversation. Where its program does not, it is ended and started again: stop always stops. */
  async #stop(running: Running): Promise<null> {
    const { program, mirror: { since } } = running;
    const told = await Promise.race([program.call("stop").then(() => true, () => true), sleep(this.limits.stop).then(() => false)]);
    const end = () => program.kill("The Keyser engine did not answer, so it was ended.");
    if (!told) end();
    else if (since !== null) setTimeout(() => running.program === program && running.mirror.since === since && end(), this.limits.stopped);
    return null;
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
      open: async ({ folder, session, browserPanel, cut, mode }) => {
        const running = await this.#open(folder, session, browserPanel === true, String(cut ?? ""), mode);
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
      call: ({ chat, method, params }) => (method === "stop" ? this.#stop(this.#chat(chat)) : this.#chat(chat).program.call(String(method), params)),
      close: async ({ chat }) => {
        const running = this.#chats.get(chat);
        if (!running) return null;
        this.#chats.delete(chat);
        this.#tell();
        const ending = running.program.end();
        this.#ending.set(ending, running.mirror.state?.id ?? running.session);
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
        if (typeof id !== "number") return;
        // Asked by whoever started the hub, to see whether it still takes anything in.
        if (method === "ping") return send({ id, result: null });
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
    await Promise.all([...all.map((c) => c.program.end()), ...this.#ending.keys()]);
  }
}

/** The hub for one app: the app is the first screen, on standard input and output, and the hub ends when the app does. */
export async function serveHub(version: string): Promise<number> {
  const write = process.stdout.write.bind(process.stdout);
  // Anything else that prints would break the line format, so it goes where the app keeps its log.
  process.stdout.write = ((text: string | Uint8Array) => process.stderr.write(text)) as typeof process.stdout.write;
  // One thing going wrong here must not take every conversation with it. It is noted in the app's log, and the hub goes on.
  for (const kind of ["uncaughtException", "unhandledRejection"] as const) process.on(kind, (e: unknown) => process.stderr.write(`keyser hub: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`));
  // An app that was ended takes its end of the line with it. What ends the hub then is its input closing, after everything is saved.
  process.stdout.on("error", () => {});
  const hub = new Hub();
  const screen = hub.connect((message) => {
    try {
      write(toLine(message));
    } catch {
      // As above.
    }
  });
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
