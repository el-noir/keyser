// The one `keyser serve hub` behind the app. It runs every conversation, in every window, and goes on running them
// while no window is showing. What it says about which conversations are working is what the tray icon, the
// notifications and the question on closing are made from.
//
// The hub can be lost like any program. Then a new one is started and every conversation is opened in it again, so the
// windows know a conversation by a name given here, which stays the same whatever the hub of the moment calls it.
import { homedir } from "node:os";
import type { HubEvent, HubMethods, LiveChat } from "@protocol/hub.ts";
import type { ChatEvent, ChatMethods } from "@protocol/messages.ts";
import type { PhoneAction, PhoneState } from "@protocol/phone.ts";
import { Engine } from "./engine.ts";
import { log } from "./log.ts";

type Said = HubEvent | { type: "failed"; message: string };

interface Chat {
  folder: string;
  use: (event: ChatEvent) => void;
  /** What the hub calls it. */
  at: string;
  /** Settles once the hub knows it, which takes a moment after a hub was lost. */
  there: Promise<unknown>;
  /** The window let go of it, and what the hub is to be told about that once it knows the conversation. */
  gone?: "close" | "detach";
}

/** A hub does next to nothing itself, so one that says nothing for this long hangs. */
const PATIENCE_MS = 30_000;
/** A hub that is lost twice within this time is not started a third time. */
const AGAIN_MS = 60_000;
/** How long the programs of a lost hub may take to save. */
const SAVING_MS = 10_000;

let engine: Engine<Said> | undefined;
let live: LiveChat[] = [];
let made = 0;
let lostAt = 0;
let phonesOn = false;
let quitting = false;
const chats = new Map<string, Chat>();
/** Each conversation's name here, by the name the hub has for it. */
const names = new Map<string, string>();
/** What a conversation said before the answer that names it had been read. Only kept while such an answer is due. */
const early = new Map<string, ChatEvent[]>();
let opening = 0;
const watchers = new Set<(now: LiveChat[], before: LiveChat[], lost: boolean) => void>();
const phoneWatchers = new Set<(state: PhoneState) => void>();

/** `lost` when the conversations did not end but were taken away, as when the hub itself stops. */
function changed(now: LiveChat[], lost = false) {
  const before = live;
  live = now.map((c) => ({ ...c, chat: names.get(c.chat) ?? c.chat }));
  engine?.busy(live.some((c) => c.since !== null));
  for (const watch of watchers) watch(live, before, lost);
}

function hub(): Engine<Said> {
  engine ??= new Engine<Said>(["hub"], homedir(), (event) => {
    if (event.type === "live") return changed(event.chats);
    if (event.type === "phone") {
      phonesOn = event.state.on;
      return phoneWatchers.forEach((watch) => watch(event.state));
    }
    if (event.type === "chat") {
      const chat = chats.get(names.get(event.chat) ?? "");
      if (chat) chat.use(event.event);
      else if (opening) early.set(event.chat, [...(early.get(event.chat) ?? []), event.event]);
      return;
    }
    if (event.type === "failed") lost(event.message);
  }, PATIENCE_MS);
  return engine;
}

/** The hub itself stopped. Its conversations save themselves and end, and are then opened again in a new one. */
function lost(why: string) {
  log(`the hub was lost: ${why}`);
  const before = live;
  engine = undefined;
  names.clear();
  early.clear();
  changed([], true);
  const often = Date.now() - lostAt < AGAIN_MS;
  lostAt = Date.now();
  for (const [name, chat] of [...chats]) {
    if (often) {
      chats.delete(name);
      chat.use({ type: "failed", message: why });
      continue;
    }
    // The next hub counts from the start again, and may give this name to another conversation.
    chat.at = "";
    const was = before.find((c) => c.chat === name);
    chat.there = again(name, chat, was, why).catch((e: Error) => {
      if (chats.get(name) !== chat) return;
      chats.delete(name);
      chat.use({ type: "failed", message: e.message });
    });
  }
  if (phonesOn && !often) void phone({ do: "state" }).catch(() => {});
}

async function again(name: string, chat: Chat, was: LiveChat | undefined, why: string) {
  await ended(was?.pid);
  // Closed in the meantime.
  if (chats.get(name) !== chat || quitting) return;
  await join(name, chat, {
    folder: chat.folder,
    browserPanel: true,
    // One that nothing was said in was never saved, and starts afresh.
    ...(was?.title ? { session: was.session } : {}),
    ...(was && was.since !== null ? { cut: why } : {}),
    ...(was?.mode ? { mode: was.mode } : {}),
  });
}

/** Resolves once this program is gone. It was told to save and end when its hub went, and is ended if it does not. */
async function ended(pid: number | undefined): Promise<void> {
  for (const until = Date.now() + SAVING_MS; pid; await new Promise((resolve) => setTimeout(resolve, 50))) {
    try {
      process.kill(pid, Date.now() > until ? "SIGKILL" : 0);
    } catch {
      return;
    }
  }
}

const ask = <K extends keyof HubMethods>(method: K, params: HubMethods[K]["params"], first?: (result: HubMethods[K]["result"]) => void) =>
  hub().call(method, params, first as (result: unknown) => void) as Promise<HubMethods[K]["result"]>;

/** Opens a conversation in the hub under the name it has here. */
async function join(name: string, chat: Chat, params: HubMethods["open"]["params"]): Promise<void> {
  opening++;
  try {
    await ask("open", params, (at) => {
      if (chat.gone) return void ask(chat.gone, { chat: at }).catch(() => {});
      // Two windows that show one conversation would take its news from each other. The one that asked last has it.
      const other = names.get(at);
      if (other && other !== name) {
        const shown = chats.get(other);
        chats.delete(other);
        shown?.use({ type: "failed", message: "This conversation was opened in another window." });
      }
      chat.at = at;
      names.set(at, name);
      chats.set(name, chat);
      for (const event of early.get(at) ?? []) chat.use(event);
      early.delete(at);
      changed(live.map((c) => (c.chat === at ? { ...c, chat: name } : c)));
    });
  } finally {
    if (!--opening) early.clear();
  }
}

/** Starts a conversation, or joins the one that is already running for a saved conversation. */
export async function openChat(folder: string, session: string | undefined, onEvent: (chat: string, event: ChatEvent) => void): Promise<string> {
  const name = `c-${++made}`;
  const chat: Chat = { folder, use: (event) => onEvent(name, event), at: "", there: Promise.resolve() };
  // The app has a browser pane for the agent to work in, which a screen elsewhere would not.
  await join(name, chat, { folder, browserPanel: true, ...(session ? { session } : {}) });
  return name;
}

export async function callChat(name: string, method: keyof ChatMethods, params: unknown) {
  const chat = chats.get(name);
  await chat?.there;
  if (!chat || chats.get(name) !== chat) throw new Error("This conversation is closed.");
  return ask("call", { chat: chat.at, method, params });
}

function forget(name: string, gone: Chat["gone"]): Chat | undefined {
  const chat = chats.get(name);
  if (!chat) return undefined;
  chat.gone = gone;
  chats.delete(name);
  names.delete(chat.at);
  return chat;
}

export function closeChat(name: string) {
  const chat = forget(name, "close");
  if (!chat || !engine) return;
  if (chat.at) void ask("close", { chat: chat.at }).catch(() => {});
  // Known here at once, so that nothing asks about work that has just been ended.
  changed(live.filter((c) => c.chat !== name));
}

/** Lets go of a conversation without ending it: whoever opens it next is told all of it from the start. */
export async function leaveChat(name: string): Promise<void> {
  const chat = forget(name, "detach");
  if (chat?.at && engine) await ask("detach", { chat: chat.at }).catch(() => {});
}

/** The conversations that are running now. */
export const liveChats = () => live;

/** Conversations where the agent is busy, a question it is waiting on included. */
export const working = (folder?: string) => live.filter((c) => c.since !== null && (folder === undefined || c.folder === folder));

export function onLive(watch: (now: LiveChat[], before: LiveChat[], lost: boolean) => void) {
  watchers.add(watch);
}

/** Phones as screens of the hub. Asking starts the hub, which listens for phones again if it did when it last ran. */
export const phone = (action: PhoneAction) => ask("phone", action, (state) => void (phonesOn = state.on));

export function onPhone(watch: (state: PhoneState) => void) {
  phoneWatchers.add(watch);
}

/** Stops the work in these conversations. What was said and done is kept. */
export const stopWork = (which: LiveChat[] = working()) => Promise.all(which.map((c) => callChat(c.chat, "stop", undefined).catch(() => {})));

/** Ends the hub, which gives every conversation the moment it needs to save. */
export function closeHub() {
  quitting = true;
  engine?.close(8000);
  engine = undefined;
}
