// The door a phone comes in by. While it is on, the hub listens on this computer's network, serves the phone its page,
// and speaks the sealed link described in @agent-harness/protocol/phone.ts. It is off until the person turns it on.
//
// A phone gets in with a code shown on this computer, which works once and for a few minutes, and only after the
// person says yes here to the number both show. From then on it holds a key of its own, which can be taken away.
// Everything but the page itself and the two opening lines is sealed (seal.ts). A phone is a screen of the hub like
// the desktop app, but it can only ask for what `asks` below lets through.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import type { Server, ServerWebSocket } from "bun";
import { Channel, fromText, newPair, randomKey, toText } from "@agent-harness/phone/seal.ts";
import page from "@agent-harness/phone/page/index.html";
import type { LiveChat } from "@agent-harness/protocol/hub.ts";
import { PHONE_LINK, PHONE_SEES, type FromPhone, type HubHello, type PhoneAction, type PhoneDevice, type PhoneHello, type PhoneRefusal, type PhoneState, type ToPhone } from "@agent-harness/protocol/phone.ts";
import type { FromHub, Hub, Screen } from "./hub.ts";

const PORT = 7317;
/** How long a code can be scanned, and how long a phone waits for its yes. */
const INVITE_MS = 5 * 60_000;
const ASKING_MS = 2 * 60_000;
/** A connection that has not shown its key by then is dropped. */
const HELLO_MS = 15_000;
const STRANGERS = 8;

interface Saved {
  on: boolean;
  port: number;
  devices: { id: string; name: string; key: string; added: number; seen: number }[];
}

interface Visitor {
  stage: "hello" | "proof" | "asking" | "open" | "gone";
  channel?: Channel;
  /** The device it is, once known. */
  device?: string;
  /** What it claimed to be before proving it. */
  claim?: string;
  name?: string;
  screen?: Screen;
  waiting: Map<number, { resolve: (value: unknown) => void; reject: (e: Error) => void }>;
  count: number;
  timer?: ReturnType<typeof setTimeout>;
}

type Socket = ServerWebSocket<Visitor>;

/** This computer's addresses that a phone on the same network could reach, the likeliest first. */
export function addresses(all = networkInterfaces()): PhoneState["addresses"] {
  const found: { address: string; network: string; rank: number }[] = [];
  for (const [network, list] of Object.entries(all)) {
    for (const a of list ?? []) {
      if (a.family !== "IPv4" || a.internal || a.address.startsWith("169.254.")) continue;
      // Adapters that lead to virtual machines and containers, not to the room's network.
      const virtual = /vethernet|wsl|virtual|vmware|vbox|docker|hyper-v|loopback|^br-|^veth|^tun|^tap|^utun/i.test(network);
      const home = /^192\.168\./.test(a.address) ? 0 : /^10\./.test(a.address) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(a.address) ? 2 : 3;
      found.push({ address: a.address, network, rank: (virtual ? 10 : 0) + home });
    }
  }
  return found.sort((a, b) => a.rank - b.rank).map(({ address, network }) => ({ address, network }));
}

const clean = (name: unknown) => (typeof name === "string" ? name.replace(/[^\p{L}\p{N} .,()'_-]/gu, "").trim().slice(0, 60) : "") || "A phone";

/** The conversations as a phone is told of them. */
const shown = (chats: LiveChat[]) => chats.map(({ pid: _, ...chat }) => chat);

export class PhoneDoor {
  #saved: Saved;
  #file: string;
  #server: Server<Visitor> | undefined;
  #error: string | undefined;
  #invite: { secret: Uint8Array; address: string; until: number; timer: ReturnType<typeof setTimeout> } | undefined;
  #asking: { socket: Socket; name: string; number: string } | undefined;
  #sockets = new Set<Socket>();

  /** `changed` is told whenever what the desktop app shows about phones is different. */
  constructor(private hub: Hub, home: string, private version: string, private changed: (state: PhoneState) => void = () => {}, private listen = "0.0.0.0") {
    this.#file = join(home, "phone.json");
    this.#saved = { on: false, port: PORT, devices: [] };
    try {
      const saved = JSON.parse(readFileSync(this.#file, "utf8")) as Partial<Saved>;
      this.#saved = { on: saved.on === true, port: Number.isInteger(saved.port) ? saved.port! : PORT, devices: Array.isArray(saved.devices) ? saved.devices.filter((d) => d && typeof d.id === "string" && fromText(d.key, 32)) : [] };
    } catch {
      // Nothing saved yet, or not readable: phones are off and none is known.
    }
    if (this.#saved.on) this.#start();
  }

  state(): PhoneState {
    const online = new Set([...this.#sockets].filter((s) => s.data.stage === "open").map((s) => s.data.device));
    const port = this.#server?.port ?? this.#saved.port;
    return {
      on: this.#server !== undefined,
      ...(this.#error ? { error: this.#error } : {}),
      port,
      addresses: addresses(),
      ...(this.#invite ? { invite: { link: `http://${this.#invite.address}:${port}/#${toText(this.#invite.secret)}`, address: this.#invite.address, until: this.#invite.until } } : {}),
      ...(this.#asking ? { asking: { name: this.#asking.name, number: this.#asking.number } } : {}),
      devices: this.#saved.devices.map(({ id, name, added, seen }): PhoneDevice => ({ id, name, added, seen, online: online.has(id) })),
    };
  }

  act(action: PhoneAction): PhoneState {
    switch (action.do) {
      case "state":
        return this.state();
      case "on":
        this.#saved.on = true;
        if (!this.#server) this.#start();
        break;
      case "off":
        this.#saved.on = false;
        this.#stop("off");
        break;
      case "invite": {
        if (!this.#server) throw new Error("Turn this on first.");
        const address = action.address ?? addresses()[0]?.address;
        if (!address || !/^[\d.]+$/.test(address)) throw new Error("This computer is not on a network a phone could reach. Connect it to your Wi-Fi and try again.");
        this.#uninvite();
        this.#invite = { secret: randomKey(), address, until: Date.now() + INVITE_MS, timer: setTimeout(() => (this.#uninvite(), this.#tell()), INVITE_MS) };
        break;
      }
      case "uninvite":
        this.#uninvite();
        this.#refuse("refused");
        break;
      case "allow":
        this.#allow();
        break;
      case "refuse":
        this.#refuse("refused");
        break;
      case "remove": {
        this.#saved.devices = this.#saved.devices.filter((d) => d.id !== action.device);
        for (const socket of [...this.#sockets]) if (socket.data.device === action.device) this.#hangUp(socket, "removed");
        break;
      }
      default:
        throw new Error("This version of keyser does not know that.");
    }
    this.#save();
    return this.#tell();
  }

  /** Hangs up on every phone and stops listening. What is saved stays as it is. */
  close() {
    this.#stop("off");
  }

  #tell(): PhoneState {
    const state = this.state();
    this.changed(state);
    return state;
  }

  #save() {
    try {
      mkdirSync(join(this.#file, ".."), { recursive: true });
      // The keys in here let a phone in, so only this account may read the file.
      writeFileSync(this.#file, JSON.stringify(this.#saved, null, 2), { mode: 0o600 });
      if (process.platform !== "win32" && existsSync(this.#file)) chmodSync(this.#file, 0o600);
    } catch {
      // Not saved: phones have to be let in again after a restart.
    }
  }

  #uninvite() {
    if (this.#invite) clearTimeout(this.#invite.timer);
    this.#invite = undefined;
  }

  #start() {
    this.#error = undefined;
    for (let port = this.#saved.port; port < this.#saved.port + 20; port++) {
      try {
        this.#server = Bun.serve<Visitor>({
          hostname: this.listen,
          port,
          development: false,
          // Never share the port with another program, whatever the system would allow.
          reusePort: false,
          routes: { "/": page },
          fetch: (request, server) => {
            const url = new URL(request.url);
            if (url.pathname !== "/link") return new Response("Not found", { status: 404 });
            // A page from anywhere else has no business opening this link, whatever keys it lacks.
            const origin = request.headers.get("origin");
            if (origin && new URL(origin).host !== request.headers.get("host")) return new Response("Not allowed", { status: 403 });
            if ([...this.#sockets].filter((s) => s.data.stage !== "open").length >= STRANGERS) return new Response("Busy", { status: 503 });
            return server.upgrade(request, { data: { stage: "hello", waiting: new Map(), count: 0 } }) ? undefined : new Response("Not found", { status: 404 });
          },
          websocket: {
            maxPayloadLength: 256 * 1024,
            open: (socket) => {
              this.#sockets.add(socket);
              socket.data.timer = setTimeout(() => this.#drop(socket), HELLO_MS);
            },
            message: (socket, message) => void this.#heard(socket, message),
            close: (socket) => this.#left(socket),
          },
        });
        this.#saved.port = port;
        return;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") {
          this.#error = `This computer would not let Keyser listen for phones: ${e instanceof Error ? e.message : String(e)}`;
          return;
        }
      }
    }
    this.#error = "Keyser could not find a free port to listen for phones on.";
  }

  #stop(why: "off") {
    this.#uninvite();
    for (const socket of [...this.#sockets]) this.#hangUp(socket, why);
    void this.#server?.stop(true);
    this.#server = undefined;
  }

  #say(socket: Socket, message: ToPhone) {
    if (socket.data.channel && socket.data.stage !== "gone") socket.send(socket.data.channel.seal(message));
  }

  /** Ends a connection that did something a real phone never does. It is told nothing. */
  #drop(socket: Socket, why?: PhoneRefusal) {
    if (why) socket.send(JSON.stringify({ error: why } satisfies HubHello));
    socket.close();
  }

  #hangUp(socket: Socket, why: "refused" | "removed" | "off") {
    this.#say(socket, { bye: why });
    socket.close();
  }

  #left(socket: Socket) {
    const visitor = socket.data;
    const was = visitor.stage;
    visitor.stage = "gone";
    clearTimeout(visitor.timer);
    this.#sockets.delete(socket);
    visitor.screen?.leave();
    for (const { reject } of visitor.waiting.values()) reject(new Error("The phone left."));
    if (this.#asking?.socket === socket) this.#asking = undefined;
    const device = this.#saved.devices.find((d) => d.id === visitor.device);
    if (was === "open" && device) {
      device.seen = Date.now();
      this.#save();
    }
    if (was === "open" || was === "asking") this.#tell();
  }

  async #heard(socket: Socket, message: string | Buffer) {
    const visitor = socket.data;
    if (visitor.stage === "hello") {
      if (typeof message !== "string") return this.#drop(socket);
      let hello: PhoneHello;
      try {
        hello = JSON.parse(message) as PhoneHello;
      } catch {
        return this.#drop(socket);
      }
      if (hello?.v !== PHONE_LINK) return this.#drop(socket, "version");
      const theirs = fromText(hello.pub, 32);
      if (!theirs || typeof hello.as !== "string") return this.#drop(socket);
      const secret = hello.as === "new" ? (this.#invite && this.#invite.until > Date.now() && !this.#asking ? this.#invite.secret : null) : fromText(this.#saved.devices.find((d) => d.id === hello.as)?.key, 32);
      if (!secret) return this.#drop(socket, hello.as === "new" ? "code" : "removed");
      const mine = newPair();
      visitor.channel = new Channel("hub", mine, theirs, secret);
      visitor.claim = hello.as;
      visitor.stage = "proof";
      socket.send(JSON.stringify({ v: PHONE_LINK, pub: toText(mine.publicKey) } satisfies HubHello));
      return;
    }
    if (typeof message === "string" || !visitor.channel) return this.#drop(socket);
    const said = visitor.channel.open<FromPhone>(new Uint8Array(message));
    // Not sealed with the secret this connection is meant to share: the wrong code, an old key, or something made up.
    if (!said) return this.#drop(socket, visitor.stage === "proof" ? (visitor.claim === "new" ? "code" : "removed") : undefined);

    if (visitor.stage === "proof") {
      if (!("hello" in said)) return this.#drop(socket);
      clearTimeout(visitor.timer);
      visitor.name = clean(said.hello?.name);
      if (visitor.claim !== "new") {
        visitor.device = visitor.claim;
        return this.#welcome(socket);
      }
      // The code has done its work. It lets nobody else in, whatever the answer here turns out to be.
      if (!this.#invite || this.#asking) return this.#drop(socket, "code");
      this.#uninvite();
      const number = String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 9000));
      this.#asking = { socket, name: visitor.name, number };
      visitor.stage = "asking";
      visitor.timer = setTimeout(() => this.#asking?.socket === socket && this.#refuse("refused"), ASKING_MS);
      this.#say(socket, { wait: { number } });
      this.#tell();
      return;
    }
    if (visitor.stage !== "open" || !("method" in said) || typeof said.id !== "number") return this.#drop(socket);
    try {
      this.#say(socket, { id: said.id, result: (await this.#asks(visitor, String(said.method), (said.params ?? {}) as Record<string, unknown>)) ?? null });
    } catch (e) {
      this.#say(socket, { id: said.id, error: e instanceof Error ? e.message : String(e) });
    }
  }

  #allow() {
    const asking = this.#asking;
    if (!asking) throw new Error("That phone is no longer waiting. Scan a new code with it.");
    this.#asking = undefined;
    clearTimeout(asking.socket.data.timer);
    const device = { id: toText(randomKey().slice(0, 9)), name: asking.name, key: toText(randomKey()), added: Date.now(), seen: Date.now() };
    this.#saved.devices.push(device);
    asking.socket.data.device = device.id;
    this.#say(asking.socket, { paired: { id: device.id, key: device.key } });
    this.#welcome(asking.socket);
  }

  #refuse(why: "refused") {
    const asking = this.#asking;
    if (!asking) return;
    this.#asking = undefined;
    this.#hangUp(asking.socket, why);
  }

  /** The phone has shown that it holds a key. From here it is a screen of the hub. */
  #welcome(socket: Socket) {
    const visitor = socket.data;
    visitor.stage = "open";
    visitor.screen = this.hub.connect((message) => this.#fromHub(socket, message));
    const device = this.#saved.devices.find((d) => d.id === visitor.device);
    if (device) device.seen = Date.now();
    this.#say(socket, { ready: { computer: hostname(), version: this.version, now: Date.now(), chats: shown(this.hub.live()) } });
    this.#tell();
  }

  #fromHub(socket: Socket, message: FromHub) {
    const visitor = socket.data;
    if ("id" in message) {
      const call = visitor.waiting.get(message.id);
      visitor.waiting.delete(message.id);
      if ("error" in message) call?.reject(new Error(message.error));
      else call?.resolve(message.result);
      return;
    }
    const event = message.event;
    if (event.type === "live") this.#say(socket, { event: { type: "live", chats: shown(event.chats) } });
    else if (event.type === "chat" && PHONE_SEES.has(event.event.type)) this.#say(socket, { event });
  }

  #hub(visitor: Visitor, method: string, params: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = ++visitor.count;
      visitor.waiting.set(id, { resolve, reject });
      void visitor.screen!.request({ id, method, params });
    });
  }

  /** Everything a phone may ask for. What is not named here does not exist for a phone. */
  #asks(visitor: Visitor, method: string, params: Record<string, unknown>): Promise<unknown> | LiveChat[] {
    if (method === "live") return shown(this.hub.live());
    if (!["attach", "detach", "send", "stop", "answer"].includes(method)) throw new Error(`A phone cannot ask for "${method}".`);
    const chat = params.chat;
    if (typeof chat !== "string") throw new Error("Which conversation?");
    switch (method) {
      case "attach":
      case "detach":
        return this.#hub(visitor, method, { chat });
      case "send":
        if (typeof params.text !== "string" || !params.text.trim() || params.text.length > 100_000) throw new Error("There is nothing to send, or far too much.");
        return this.#hub(visitor, "call", { chat, method: "send", params: { text: params.text } });
      case "stop":
        return this.#hub(visitor, "call", { chat, method: "stop" });
      case "answer": {
        const answer = params.answer as { choice?: unknown; text?: unknown } | undefined;
        const choice = answer?.choice;
        if (typeof params.id !== "number" || typeof choice !== "string") throw new Error("That is not an answer.");
        if (["yes", "remember", "session", "no"].includes(choice)) return this.#hub(visitor, "call", { chat, method: "answer", params: { id: params.id, answer: { choice } } });
        if ((choice === "instead" || choice === "option") && typeof answer?.text === "string" && answer.text.length <= 100_000) return this.#hub(visitor, "call", { chat, method: "answer", params: { id: params.id, answer: { choice, text: answer.text } } });
        throw new Error("That is not an answer.");
      }
      default:
        throw new Error("That is not an answer.");
    }
  }
}
