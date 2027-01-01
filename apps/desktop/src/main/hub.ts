// The one `keyser serve hub` behind the app. It runs every conversation, in every window, and goes on running them
// while no window is showing. What it says about which conversations are working is what the tray icon, the
// notifications and the question on closing are made from.
import { homedir } from "node:os";
import type { HubEvent, HubMethods, LiveChat } from "@protocol/hub.ts";
import type { ChatEvent, ChatMethods } from "@protocol/messages.ts";
import type { PhoneAction, PhoneState } from "@protocol/phone.ts";
import { Engine } from "./engine.ts";

type Said = HubEvent | { type: "failed"; message: string };

let engine: Engine<Said> | undefined;
let live: LiveChat[] = [];
const chats = new Map<string, (event: ChatEvent) => void>();
/** What a conversation said before the answer that names it had been read. */
const early = new Map<string, ChatEvent[]>();
const watchers = new Set<(now: LiveChat[], before: LiveChat[], lost: boolean) => void>();
const phoneWatchers = new Set<(state: PhoneState) => void>();

/** `lost` when the conversations did not end but were taken away, as when the hub itself stops. */
function changed(now: LiveChat[], lost = false) {
  const before = live;
  live = now;
  for (const watch of watchers) watch(now, before, lost);
}

function hub(): Engine<Said> {
  engine ??= new Engine<Said>(["hub"], homedir(), (event) => {
    if (event.type === "live") return changed(event.chats);
    if (event.type === "phone") return phoneWatchers.forEach((watch) => watch(event.state));
    if (event.type === "chat") {
      const use = chats.get(event.chat);
      if (use) use(event.event);
      else early.set(event.chat, [...(early.get(event.chat) ?? []), event.event]);
      return;
    }
    // The hub itself stopped, and every conversation with it. Each says so, and the next one asked for starts a new hub.
    engine = undefined;
    const open = [...chats.values()];
    chats.clear();
    early.clear();
    for (const use of open) use({ type: "failed", message: event.message });
    changed([], true);
  });
  return engine;
}

const ask = <K extends keyof HubMethods>(method: K, params: HubMethods[K]["params"]) => hub().call(method, params) as Promise<HubMethods[K]["result"]>;

/** Starts a conversation, or joins the one that is already running for a saved conversation. */
export async function openChat(folder: string, session: string | undefined, onEvent: (chat: string, event: ChatEvent) => void): Promise<string> {
  // The app has a browser pane for the agent to work in, which a screen elsewhere would not.
  const chat = await ask("open", { folder, browserPanel: true, ...(session ? { session } : {}) });
  chats.set(chat, (event) => onEvent(chat, event));
  for (const event of early.get(chat) ?? []) onEvent(chat, event);
  early.delete(chat);
  return chat;
}

export const callChat = (chat: string, method: keyof ChatMethods, params: unknown) => ask("call", { chat, method, params });

export function closeChat(chat: string) {
  if (!chats.delete(chat) || !engine) return;
  void ask("close", { chat }).catch(() => {});
  // Known here at once, so that nothing asks about work that has just been ended.
  changed(live.filter((c) => c.chat !== chat));
}

/** The conversations that are running now. */
export const liveChats = () => live;

/** Conversations where the agent is busy, a question it is waiting on included. */
export const working = (folder?: string) => live.filter((c) => c.since !== null && (folder === undefined || c.folder === folder));

export function onLive(watch: (now: LiveChat[], before: LiveChat[], lost: boolean) => void) {
  watchers.add(watch);
}

/** Phones as screens of the hub. Asking starts the hub, which listens for phones again if it did when it last ran. */
export const phone = (action: PhoneAction) => ask("phone", action);

export function onPhone(watch: (state: PhoneState) => void) {
  phoneWatchers.add(watch);
}

/** Stops the work in these conversations. What was said and done is kept. */
export const stopWork = (which: LiveChat[] = working()) => Promise.all(which.map((c) => callChat(c.chat, "stop", undefined).catch(() => {})));

/** Ends the hub, which gives every conversation the moment it needs to save. */
export function closeHub() {
  engine?.close(8000);
  engine = undefined;
}
