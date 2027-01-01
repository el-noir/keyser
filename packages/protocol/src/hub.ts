// What a screen and `keyser serve hub` say to each other. The hub keeps conversations running whether or not anything is
// looking at them, and any number of screens may watch and steer the same one: the desktop app's window, and later a
// phone. A screen that arrives in the middle of the work is first told everything so far, and then what happens next.
import { withDelta, type AskMode, type AskView, type ChatEvent, type ChatMethods, type ChatState, type Item } from "./messages.ts";
import type { PhoneAction, PhoneState } from "./phone.ts";

/** One conversation the hub is running. */
export interface LiveChat {
  /** The hub's own name for it, used in every call and event. */
  chat: string;
  /** The project folder it works in. */
  folder: string;
  /** The saved conversation's id, once the program has said it. */
  session: string;
  title: string;
  /** When the work in progress started, or null while the agent waits for the person. */
  since: number | null;
  /** The question the work is waiting on, if any. */
  ask?: { kind: AskView["kind"]; title: string; body: string };
  /** How the last piece of work ended ("done", "aborted", "error" and so on, or "cut" when its program was lost in the middle of it), until the next begins. */
  ended?: string;
  /** How many screens are watching it. */
  watchers: number;
  /** Its program, so that an app whose hub was lost can wait until that has saved. Phones are not told. */
  pid?: number;
  /** When it asks before acting, once the program has said it. */
  mode?: AskMode;
}

export interface HubMethods {
  /** Starts a conversation in a folder, or joins the one already running for that saved conversation. The caller watches it from here on. */
  open: { params: { folder: string; session?: string; /** The screen has a browser panel the agent may work in. Only the desktop app says so. */ browserPanel?: boolean; /** The conversation was at work when the hub before this one was lost: why, in words. It is opened from where it was saved and says so. */ cut?: string; /** When it asks before acting. Without it, as the saved setting has it. */ mode?: AskMode }; result: string };
  /** Watches a conversation that is running: a `ready` event with everything so far, then what follows. */
  attach: { params: { chat: string }; result: null };
  /** Stops watching. The conversation runs on. */
  detach: { params: { chat: string }; result: null };
  /** Asks the conversation's own program for something, exactly as `keyser serve chat` takes it. */
  call: { params: { chat: string; method: keyof ChatMethods | (string & {}); params?: unknown }; result: unknown };
  /** Ends a conversation for everyone. Work in progress stops and is saved. */
  close: { params: { chat: string }; result: null };
  /** Every conversation that is running. */
  live: { params: undefined; result: LiveChat[] };
  /** Phones as screens: turns them on and off, makes the code a new phone scans, lets a phone in or removes one. Only the desktop app can ask this. */
  phone: { params: PhoneAction; result: PhoneState };
}

export type HubEvent =
  /** Something happened in a conversation the screen is watching. */
  | { type: "chat"; chat: string; event: ChatEvent }
  /** The list of running conversations changed: one started or ended, began or finished work, or has a question. */
  | { type: "live"; chats: LiveChat[] }
  /** Something about phones changed: one asks to be let in, connected or left. */
  | { type: "phone"; state: PhoneState };

/** What a conversation has come to so far, kept so that a screen arriving late can be shown all of it. */
export interface Mirror {
  state: ChatState | null;
  items: Item[];
  asks: AskView[];
  since: number | null;
  plan: Extract<ChatEvent, { type: "plan" }>["steps"];
  /** How the last piece of work ended, until the next begins. */
  ended: string | null;
  /** Set once the conversation could not go on. */
  failed: string | null;
  /** True while text is arriving that belongs to the last item. */
  writing: boolean;
}

/** Most steps whose pictures are kept. They are by far the largest thing a conversation holds, and a saved one is opened with as many. */
const MAX_PICTURES = 12;

/** Lets go of the pictures of all but the newest steps that have some. */
export function fewerPictures(items: Item[]): Item[] {
  const held = items.flatMap((it, at) => (it.kind === "step" && it.step.pictures ? [at] : []));
  if (held.length <= MAX_PICTURES) return items;
  const old = new Set(held.slice(0, -MAX_PICTURES));
  return items.map((it, at) => {
    if (!old.has(at) || it.kind !== "step") return it;
    const { pictures: _, ...step } = it.step;
    return { kind: "step", step };
  });
}

export const emptyMirror = (): Mirror => ({ state: null, items: [], asks: [], since: null, plan: [], ended: null, failed: null, writing: false });

/** Takes in one event. Events it does not know change nothing, so a newer program can say more than this file knows. */
export function fold(m: Mirror, event: ChatEvent): Mirror {
  switch (event.type) {
    case "ready":
      return { ...emptyMirror(), state: event.state, items: [...event.items] };
    case "state":
      return { ...m, state: event.state };
    case "item": {
      // Said while the agent was busy: it belongs inside the work, not at the head of a new turn.
      const item = event.item.kind === "user" && m.since !== null ? { ...event.item, waiting: true } : event.item;
      return { ...m, items: [...m.items, item], writing: false };
    }
    case "delta": {
      const end = m.items[m.items.length - 1];
      const before = end?.kind === "text" ? m.items.slice(0, -1) : m.items;
      const text = withDelta(end?.kind === "text" ? end.text : "", event);
      return { ...m, items: text ? [...before, { kind: "text", text }] : before, writing: text !== "" };
    }
    case "step": {
      const at = m.items.findLastIndex((i) => i.kind === "step" && i.step.n === event.step.n);
      if (at < 0) return m;
      const items = m.items.with(at, { kind: "step", step: event.step });
      return { ...m, items: event.step.pictures ? fewerPictures(items) : items };
    }
    case "plan":
      return { ...m, plan: event.steps };
    case "ask":
      return { ...m, asks: [...m.asks, event.ask] };
    case "asked":
      return { ...m, asks: m.asks.filter((a) => a.id !== event.id) };
    case "working":
      return { ...m, since: event.since, plan: [], ended: null };
    case "idle":
      return { ...m, since: null, plan: [], asks: [], writing: false, ended: event.status };
    case "failed":
      return { ...m, failed: event.message, since: null, asks: [] };
    default:
      return m;
  }
}

/** The events that bring a screen which has seen nothing to where the conversation is now. */
export function snapshot(m: Mirror): ChatEvent[] {
  if (!m.state) return m.failed === null ? [] : [{ type: "failed", message: m.failed }];
  return [
    { type: "ready", state: m.state, items: m.items },
    ...(m.since !== null ? [{ type: "working", since: m.since } as const] : []),
    ...(m.plan.length ? [{ type: "plan", steps: m.plan } as const] : []),
    ...m.asks.map((ask) => ({ type: "ask", ask }) as const),
    ...(m.failed !== null ? [{ type: "failed", message: m.failed } as const] : []),
  ];
}
