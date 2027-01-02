// The open conversations. Each one is a keyser program of its own, started when its tab is first looked at.
import { create } from "zustand";
import type { AskAnswer, ChatEvent, ChatMethods, Params, PastChat, Result } from "@protocol/messages.ts";
import { errorText } from "@/lib/words.ts";
import { account, attempt, say, settleCutOff, useApp } from "./app.ts";
import { together } from "./arrive.ts";
import { useFiles } from "./files.ts";
import { followWork, forgetLive } from "./live.ts";
import { apply, emptyTalk, type Talk } from "./transcript.ts";

export interface Chat {
  key: string;
  /** The program behind it, once started. */
  engine: string | null;
  /** The saved conversation it continues. */
  session?: string;
  title: string;
  draft: string;
  /** Sent before the program was ready for it. */
  early?: string;
  talk: Talk;
}

interface ChatsState {
  chats: Record<string, Chat>;
  order: string[];
  active: string;
  past: PastChat[];
  reset: () => void;
  retry: () => void;
  open: (session?: string, title?: string) => void;
  close: (key: string) => void;
  select: (key: string) => void;
  receive: (engine: string, event: ChatEvent) => void;
  draft: (key: string, text: string) => void;
  loadPast: () => Promise<void>;
}

let made = 0;
/** A program that has not taken a message by then is stuck, or the computer is. */
const SLOW_MS = 8000;
/** Steps that change files, after which the tree and the changes are looked at again. */
const CHANGES = new Set(["write", "edit", "bash", "workers"]);

export const useChats = create<ChatsState>((set, get) => {
  const change = (key: string, by: (chat: Chat) => Chat) => set((s) => (s.chats[key] ? { chats: { ...s.chats, [key]: by(s.chats[key]) } } : s));

  /** Starts the program for a tab that is being looked at. */
  const wake = async (key: string) => {
    const chat = get().chats[key];
    if (!chat || chat.engine !== null) return;
    change(key, (c) => ({ ...c, engine: "", talk: emptyTalk() }));
    waking++;
    try {
      const engine = await window.keyser.call("chatOpen", chat.session ? { session: chat.session } : {});
      if (get().chats[key]) {
        change(key, (c) => ({ ...c, engine }));
        // Older than anything that is still held back, so these do not wait behind it.
        for (const event of early.get(engine) ?? []) use(engine, event);
      } else void window.keyser.call("chatClose", { chat: engine });
      early.delete(engine);
    } catch (e) {
      change(key, (c) => ({ ...c, talk: apply(c.talk, { type: "failed", message: errorText(e) }) }));
    } finally {
      if (!--waking) early.clear();
    }
  };
  /** Events that came before the answer that names their program. Only kept while such an answer is due. */
  const early = new Map<string, ChatEvent[]>();
  let waking = 0;

  /** Takes in what a conversation says. */
  const use = (engine: string, event: ChatEvent) => {
    const chat = Object.values(get().chats).find((c) => c.engine === engine);
    if (!chat) return void (waking && early.set(engine, [...(early.get(engine) ?? []), event]));
    change(chat.key, (c) => {
      const talk = apply(c.talk, event);
      return { ...c, talk, title: talk.state?.title || c.title };
    });
    // Started again in the middle of work, because its program was lost. Carrying on is offered as after a power cut.
    const project = useApp.getState().project;
    if (event.type === "ready" && chat.talk.since !== null && project) useApp.setState((s) => ({ cutOff: [...s.cutOff.filter((c) => c.session !== event.state.id), { root: project.root, session: event.state.id, title: event.state.title }] }));
    if (event.type === "ready" && chat.early) {
      change(chat.key, ({ early: _, ...c }) => c);
      void send(get().chats[chat.key]!, chat.early);
    }
    followWork(event, chat.key === get().active);
    if (event.type === "idle") void get().loadPast();
    if (event.type === "idle" || (event.type === "step" && CHANGES.has(event.step.tool))) useFiles.getState().refresh();
  };

  return {
    chats: {}, order: [], active: "", past: [],
    reset: () => {
      early.clear();
      forgetLive();
      set({ chats: {}, order: [], active: "", past: [] });
    },
    retry: () => {
      // A conversation that was under way when its program stopped is opened again from where it was last saved.
      for (const [key, chat] of Object.entries(get().chats)) if (chat.talk.status === "failed") change(key, (c) => ({ ...c, engine: null, talk: emptyTalk(), ...(c.talk.state && c.talk.turns.length ? { session: c.talk.state.id } : {}) }));
      void wake(get().active);
    },
    open: (session, title = "New chat") => {
      const there = session ? Object.values(get().chats).find((c) => (c.talk.state?.id ?? c.session) === session) : undefined;
      if (there) return get().select(there.key);
      const key = `c${++made}`;
      set((s) => ({ chats: { ...s.chats, [key]: { key, engine: null, title, draft: "", talk: emptyTalk(), ...(session ? { session } : {}) } }, order: [...s.order, key], active: key }));
      void wake(key);
    },
    close: (key) => {
      const { chats, order, active } = get();
      const engine = chats[key]?.engine;
      if (engine) void window.keyser.call("chatClose", { chat: engine });
      const rest = order.filter((k) => k !== key);
      const { [key]: _, ...others } = chats;
      set({ chats: others, order: rest });
      if (active === key) {
        const next = rest[Math.min(order.indexOf(key), rest.length - 1)];
        if (next) get().select(next);
        else get().open();
      }
    },
    select: (key) => {
      set({ active: key });
      void wake(key);
    },
    receive: together(use),
    draft: (key, draft) => change(key, (c) => ({ ...c, draft })),
    loadPast: async () => {
      const folder = useApp.getState().project?.root;
      if (!folder) return;
      const past = await account("chats", { folder }).catch(() => []);
      if (useApp.getState().project?.root === folder) set({ past });
    },
  };
});

/** Asks the program behind a chat for something. */
export function ask<K extends keyof ChatMethods>(chat: Chat, method: K, params?: Params<ChatMethods, K>): Promise<Result<ChatMethods, K>> {
  if (!chat.engine) return Promise.reject(new Error("This conversation is not open yet."));
  return window.keyser.call("chatCall", { chat: chat.engine, method, params }) as Promise<Result<ChatMethods, K>>;
}

export const answer = (chat: Chat, id: number, reply: AskAnswer) => attempt(ask(chat, "answer", { id, answer: reply }));

/** Sends what was typed. With a question open, the words answer it instead. */
export async function send(given: Chat, text: string): Promise<void> {
  // The chat as it is now, not as it was when the screen was last drawn: it may have finished opening since, and putting
  // the older one back would leave it waiting for a start that has already happened.
  const chat = useChats.getState().chats[given.key] ?? given;
  // Not everything that is sent was in the box: "Carry on" is not, and other words may be waiting there.
  const draft = chat.draft.trim() === text.trim() ? "" : chat.draft;
  if (chat.talk.status === "opening") return useChats.setState((s) => ({ chats: { ...s.chats, [chat.key]: { ...chat, draft, early: chat.early ? `${chat.early}\n${text}` : text } } }));
  const open = chat.talk.asks[0];
  const sent = open ? ask(chat, "answer", { id: open.id, answer: { choice: open.kind === "question" ? "option" : "instead", text } }) : ask(chat, "send", { text });
  useChats.getState().draft(chat.key, draft);
  // Whatever is said next takes the place of what was cut off.
  const session = chat.talk.state?.id;
  if (session && useApp.getState().cutOff.some((c) => c.session === session)) settleCutOff(session);
  const slow = setTimeout(() => say("Keyser has not taken your message in yet. It is given a little longer, and started again if it does not answer."), SLOW_MS);
  const taken = await attempt(sent);
  clearTimeout(slow);
  // Words that did not arrive go back in the box, before anything typed since.
  const typed = useChats.getState().chats[chat.key]?.draft;
  if (taken === undefined) useChats.getState().draft(chat.key, typed ? `${text}\n${typed}` : text);
}

export const useActiveChat = () => useChats((s) => s.chats[s.active]);

export const chatNow = () => useChats.getState().chats[useChats.getState().active];

/** Puts a file's name in the message box. */
export function mention(path: string) {
  const chat = chatNow();
  if (!chat) return;
  const draft = chat.draft && !/\s$/.test(chat.draft) ? `${chat.draft} ` : chat.draft;
  useChats.getState().draft(chat.key, `${draft}@${path} `);
  document.querySelector<HTMLTextAreaElement>("[data-composer]")?.focus();
}
