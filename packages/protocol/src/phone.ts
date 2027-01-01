// A phone as a screen of `keyser serve hub`. Two sides are described here: what the desktop app is told about phones
// (PhoneState, the `phone` method of the hub), and what a phone and the hub say to each other.
//
// A phone may do much less than the desktop app: look at the conversations that are running, watch one, say something
// in it, answer its questions and stop its work. It cannot open folders, change settings or reach anything else.
import type { LiveChat } from "./hub.ts";
import type { AskAnswer, ChatEvent } from "./messages.ts";

/** The version of the link. A phone and a hub that differ do not talk. */
export const PHONE_LINK = 1;

// ---- What the desktop app sees ----

export interface PhoneDevice {
  id: string;
  /** What the phone called itself, such as "Chrome on Android". */
  name: string;
  /** When it was let in, and when it was last connected, in milliseconds. */
  added: number;
  seen: number;
  online: boolean;
}

export interface PhoneState {
  /** Whether this computer listens for phones at all. */
  on: boolean;
  /** Why it could not be turned on, in words for the person. */
  error?: string;
  port: number;
  /** This computer's addresses on its networks, the likeliest first. */
  addresses: { address: string; network: string }[];
  /** The link to show as a code for a new phone. It works once, and only until `until`. */
  invite?: { link: string; address: string; until: number };
  /** A phone that scanned the code and waits for a yes on this computer. Both show the same number. */
  asking?: { name: string; number: string };
  devices: PhoneDevice[];
}

export type PhoneAction =
  | { do: "state" | "on" | "off" | "uninvite" | "allow" | "refuse" }
  /** Makes a new code to scan, for the address given or the likeliest one. The code before it stops working. */
  | { do: "invite"; address?: string }
  | { do: "remove"; device: string };

// ---- What a phone and the hub say ----

/** The first thing a phone says, in the clear: who it is, and a public key made for this connection only. */
export interface PhoneHello {
  v: number;
  /** "new" for a phone that has just scanned a code, or the id it was given when it was let in. */
  as: string;
  pub: string;
}

/** The hub's answer, in the clear. Everything after it is sealed. */
export type HubHello = { v: number; pub: string } | { error: PhoneRefusal };

/** Why the hub will not talk: the code is used or too old, the phone was removed, the versions differ, or phones are turned off. */
export type PhoneRefusal = "code" | "removed" | "version" | "busy";

export interface PhoneMethods {
  live: { params: undefined; result: LiveChat[] };
  /** Watches a conversation: a `ready` event with everything so far, then what follows. */
  attach: { params: { chat: string }; result: null };
  detach: { params: { chat: string }; result: null };
  send: { params: { chat: string; text: string }; result: null };
  stop: { params: { chat: string }; result: null };
  answer: { params: { chat: string; id: number; answer: AskAnswer }; result: null };
}

/** Sealed, from the phone. The first one after the hellos is `hello`; every later one is a request. */
export type FromPhone = { hello: { name: string } } | { id: number; method: keyof PhoneMethods | (string & {}); params?: unknown };

/** Sealed, from the hub. */
export type ToPhone =
  /** A new phone: show this number and wait for the person to say yes on the computer. */
  | { wait: { number: string } }
  /** Let in. The phone keeps the id and the key, and uses them from now on. */
  | { paired: { id: string; key: string } }
  /** Connected. `now` is the hub's clock, so the phone can say how long work has been going on. */
  | { ready: { computer: string; version: string; now: number; chats: LiveChat[] } }
  | { id: number; result: unknown }
  | { id: number; error: string }
  | { event: { type: "chat"; chat: string; event: ChatEvent } | { type: "live"; chats: LiveChat[] } }
  /** The hub is about to hang up: the person said no, removed this phone, or turned phones off. */
  | { bye: "refused" | "removed" | "off" };

/** What of a conversation a phone is shown. Anything else, such as requests to the desktop app's own browser, stays on the computer. */
export const PHONE_SEES: ReadonlySet<ChatEvent["type"]> = new Set(["ready", "state", "item", "delta", "step", "plan", "activity", "ask", "asked", "working", "idle", "failed"]);
