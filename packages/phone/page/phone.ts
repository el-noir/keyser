// The phone's side of the link, and everything the page knows. The page itself only draws what is kept here.
import { emptyMirror, fold, type LiveChat, type Mirror } from "@agent-harness/protocol/hub.ts";
import type { AskAnswer } from "@agent-harness/protocol/messages.ts";
import { PHONE_LINK, type FromPhone, type HubHello, type PhoneHello, type PhoneMethods, type PhoneRefusal, type ToPhone } from "@agent-harness/protocol/phone.ts";
import { Channel, fromText, newPair, toText } from "../src/seal.ts";

export interface Talk {
  mirror: Mirror;
  /** What the agent is doing this moment, in a few words. */
  activity: string;
}

export interface Phone {
  /** Where the link stands. "scan" is a phone that holds no code and no key. */
  stage: "scan" | "connecting" | "asking" | "ready" | "lost" | "refused";
  /** The number to compare with the computer's, while asking to be let in. */
  number: string;
  /** Why the computer will not talk, when refused. */
  why: PhoneRefusal | "refused" | "removed" | "off" | "old" | "";
  computer: string;
  chats: LiveChat[];
  /** The conversation on show, or null for the list. */
  at: string | null;
  talks: Record<string, Talk>;
  /** How far the computer's clock is ahead of this phone's. */
  ahead: number;
}

const KEEP = "keyser.phone";
interface Kept {
  id: string;
  key: string;
  computer: string;
}

let phone: Phone = { stage: "scan", number: "", why: "", computer: "", chats: [], at: null, talks: {}, ahead: 0 };
const watchers = new Set<() => void>();

export const look = () => phone;
export function watch(fn: () => void) {
  watchers.add(fn);
  return () => void watchers.delete(fn);
}
function set(change: Partial<Phone>) {
  phone = { ...phone, ...change };
  for (const fn of watchers) fn();
}

function kept(): Kept | null {
  try {
    const k = JSON.parse(localStorage.getItem(KEEP) ?? "null") as Kept | null;
    return k && typeof k.id === "string" && fromText(k.key, 32) ? k : null;
  } catch {
    return null;
  }
}

/** What this phone calls itself on the computer, such as "Chrome on Android". */
export function ownName(agent = navigator.userAgent): string {
  const browser = /SamsungBrowser/.test(agent) ? "Samsung Internet" : /Firefox|FxiOS/.test(agent) ? "Firefox" : /EdgA?\//.test(agent) ? "Edge" : /OPR\//.test(agent) ? "Opera" : /Chrome|CriOS/.test(agent) ? "Chrome" : /Safari/.test(agent) ? "Safari" : "A browser";
  const device = /Android/.test(agent) ? "Android" : /iPhone/.test(agent) ? "iPhone" : /iPad/.test(agent) ? "iPad" : /Windows/.test(agent) ? "Windows" : /Mac OS/.test(agent) ? "Mac" : /Linux/.test(agent) ? "Linux" : "a device";
  return `${browser} on ${device}`;
}

let socket: WebSocket | undefined;
let channel: Channel | undefined;
let code: Uint8Array | null = null;
let count = 0;
let tries = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (e: Error) => void }>();

function say(message: FromPhone) {
  if (socket?.readyState === WebSocket.OPEN && channel) socket.send(channel.seal(message));
}

function ask<K extends keyof PhoneMethods>(method: K, params?: PhoneMethods[K]["params"]): Promise<PhoneMethods[K]["result"]> {
  return new Promise((resolve, reject) => {
    if (phone.stage !== "ready") return reject(new Error("Not connected to your computer."));
    const id = ++count;
    waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
    say({ id, method, params });
  });
}

function refused(why: Phone["why"]) {
  // A key the computer no longer knows is of no use. The next code that is scanned brings a new one.
  if (why === "removed") localStorage.removeItem(KEEP);
  set({ stage: "refused", why, chats: [], talks: {}, at: null });
}

function heard(message: ToPhone) {
  if ("wait" in message) return set({ stage: "asking", number: message.wait.number });
  if ("paired" in message) {
    code = null;
    return localStorage.setItem(KEEP, JSON.stringify({ id: message.paired.id, key: message.paired.key, computer: "" } satisfies Kept));
  }
  if ("ready" in message) {
    tries = 0;
    const k = kept();
    if (k) localStorage.setItem(KEEP, JSON.stringify({ ...k, computer: message.ready.computer }));
    // Every conversation is read afresh: what was on show before the connection broke may have moved on.
    const at = phone.at && message.ready.chats.some((c) => c.chat === phone.at) ? phone.at : null;
    set({ stage: "ready", computer: message.ready.computer, chats: message.ready.chats, ahead: message.ready.now - Date.now(), talks: {}, at });
    if (at) void open(at);
    return;
  }
  if ("bye" in message) return refused(message.bye);
  if ("id" in message) {
    const call = waiting.get(message.id);
    waiting.delete(message.id);
    if ("error" in message) call?.reject(new Error(message.error));
    else call?.resolve(message.result);
    return;
  }
  const event = message.event;
  if (event.type === "live") {
    // A conversation that was closed on the computer is no longer there to look at.
    const at = phone.at && event.chats.some((c) => c.chat === phone.at) ? phone.at : null;
    return set({ chats: event.chats, at });
  }
  const talk = phone.talks[event.chat] ?? { mirror: emptyMirror(), activity: "" };
  const inner = event.event;
  const activity = inner.type === "activity" ? inner.text : inner.type === "item" || inner.type === "delta" || inner.type === "idle" || inner.type === "ready" ? "" : talk.activity;
  set({ talks: { ...phone.talks, [event.chat]: { mirror: fold(talk.mirror, inner), activity } } });
}

function connect() {
  clearTimeout(retry);
  const k = kept();
  const secret = code ?? (k ? fromText(k.key, 32) : null);
  if (!secret) return set({ stage: "scan" });
  if (phone.stage !== "lost") set({ stage: "connecting", computer: k?.computer ?? "" });
  const mine = newPair();
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/link`);
  ws.binaryType = "arraybuffer";
  socket = ws;
  channel = undefined;
  ws.onopen = () => ws.send(JSON.stringify({ v: PHONE_LINK, as: code ? "new" : k!.id, pub: toText(mine.publicKey) } satisfies PhoneHello));
  ws.onmessage = (e) => {
    if (ws !== socket) return;
    if (typeof e.data === "string") {
      const hello = JSON.parse(e.data) as HubHello;
      if ("error" in hello) return refused(hello.error === "version" ? "old" : hello.error);
      const theirs = fromText(hello.pub, 32);
      if (!theirs) return ws.close();
      channel = new Channel("phone", mine, theirs, secret);
      return say({ hello: { name: ownName() } });
    }
    const message = channel?.open<ToPhone>(new Uint8Array(e.data as ArrayBuffer));
    // Not from the computer, or out of order. Nothing more on this connection can be trusted.
    if (!message) return ws.close();
    heard(message);
  };
  ws.onclose = () => {
    if (ws !== socket) return;
    socket = undefined;
    for (const { reject } of waiting.values()) reject(new Error("The connection to your computer was lost."));
    waiting.clear();
    if (phone.stage === "refused" || phone.stage === "scan") return;
    // A code works once. A phone that was cut off while asking has to scan a new one.
    if (code) {
      code = null;
      return set({ stage: "refused", why: "code" });
    }
    set({ stage: "lost" });
    retry = setTimeout(connect, Math.min(8000, 500 * 2 ** tries++));
  };
}

/** Starts the link: with the code in the address if there is one, otherwise with the key this phone was given. */
export function start() {
  const scanned = fromText(location.hash.slice(1), 32);
  if (scanned) {
    code = scanned;
    // The code stays out of the browser's history and out of anything the address is copied to.
    history.replaceState(null, "", location.pathname);
  }
  connect();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && phone.stage === "lost") {
      tries = 0;
      connect();
    }
  });
}

/** Shows a conversation, with everything said and done in it so far. */
export async function open(chat: string) {
  set({ at: chat });
  if (!phone.talks[chat]) await ask("attach", { chat }).catch(() => {});
}

export function back() {
  const chat = phone.at;
  set({ at: null });
  if (!chat) return;
  // Only the conversation on show is followed, so a phone on a slow network is not sent all of them.
  const { [chat]: _, ...talks } = phone.talks;
  set({ talks });
  void ask("detach", { chat }).catch(() => {});
}

export const send = (chat: string, text: string) => ask("send", { chat, text });
export const stop = (chat: string) => ask("stop", { chat });
export const answer = (chat: string, id: number, a: AskAnswer) => ask("answer", { chat, id, answer: a });

/** Forgets the key on this phone. The computer still lists it until it is removed there. */
export function forget() {
  localStorage.removeItem(KEEP);
  socket?.close();
  set({ stage: "scan", chats: [], talks: {}, at: null });
}
