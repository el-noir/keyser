// What an app and the keyser program say to each other. The app starts `keyser serve account` once, and
// `keyser serve chat` for every open conversation, then speaks JSON lines over standard input and output. An app that
// wants conversations to go on while nothing shows them starts `keyser serve hub` instead, which runs the `serve chat`
// programs itself (hub.ts).

export type AskMode = "ask" | "auto-edit" | "full-auto";

/** One request from the app. Each gets exactly one Reply with the same id. */
export interface Request<M extends string = string> {
  id: number;
  method: M;
  params?: unknown;
}

export type Reply = { id: number; result: unknown } | { id: number; error: string };

/** A line the app gets: an answer to a request, or something that happened. */
export type FromEngine = Reply | { event: ChatEvent | AccountEvent };

// ---- Accounts: providers, models, past conversations ----

export interface ProviderRow {
  id: string;
  name: string;
  /** Its state in words, such as "key saved" or "local server, not running". */
  note: string;
  ready: boolean;
  /** How to sign in from the app: paste a key, use the browser, or nothing to do here. */
  signIn: "key" | "browser" | "none";
  /** Where the provider hands out keys. */
  keyPage?: string;
  /** Paid by a subscription the person already has, so it can be signed out of once it is in use. */
  plan?: boolean;
  /** This browser sign-in shows a code to paste back, rather than finishing on its own (a Claude plan does). */
  needsCode?: boolean;
  /** What to know before signing in, such as a line about a provider's terms. */
  about?: string[];
  /** Set when it is ready only through another program's saved sign-in, such as "Claude Code". The person can go on with it or sign in themselves. */
  borrowedFrom?: string;
}

/** The `keyser` command for terminals: where it is, and whether a terminal finds it. */
export interface CommandState {
  path: string;
  installed: boolean;
  version?: string;
  onPath: boolean;
  /** The line to add to a shell's startup file when its folder is not on the PATH. */
  hint?: string;
}

/** Whether a newer release is out. `off` says why nothing is asked on its own, such as private mode. */
export interface UpdateState {
  current: string;
  latest?: string;
  newer: boolean;
  off?: string;
}

/** Something the account side reports while a request is still open. */
export type AccountEvent =
  /** A sign-in page to open in the person's browser. */
  | { type: "browser"; url: string }
  | { type: "failed"; message: string };

export interface PastChat {
  id: string;
  title: string;
  /** ISO time of the last save. */
  updated: string;
}

export interface AccountMethods {
  /** `trouble` says what is wrong with the saved settings or keys, when something is. */
  state: { params: undefined; result: { version: string; model: string | undefined; providers: ProviderRow[]; trouble?: string } };
  /** Checks the key with the provider and saves it. Fails with the provider's own words when it is refused. */
  saveKey: { params: { provider: string; key: string }; result: null };
  removeKey: { params: { provider: string }; result: null };
  /** Signs in through the browser. For a plan that shows a code, the answer comes once the page is open; otherwise when the person has finished there. */
  signIn: { params: { provider: string }; result: null };
  /** Finishes a browser sign-in that shows a code to paste back, such as a Claude plan. */
  submitCode: { params: { code: string }; result: null };
  /** Stops a sign-in or install that is going on. */
  cancelSignIn: { params: undefined; result: null };
  /** Forgets a browser or plan sign-in on this computer. Returns a note to show, if any. */
  signOut: { params: { provider: string }; result: string | null };
  models: { params: { provider: string }; result: string[] };
  /** Sends the model one test message and makes it the default. */
  useModel: { params: { model: string; untested?: boolean }; result: null };
  chats: { params: { folder: string }; result: PastChat[] };
  settings: { params: { folder: string }; result: SettingRow[] };
  saveSetting: { params: { key: string; value: string | null }; result: null };
  /** Whether a newer release is out. Asks at most once a day, or now when `fresh`, which is for a person who asked. */
  update: { params: { fresh?: boolean }; result: UpdateState };
  /** The `keyser` command for terminals: look at it, put it in place from this program, or take away what was put. */
  command: { params: { do: "status" | "install" | "remove" }; result: CommandState };
}

export interface SettingRow {
  key: string;
  label: string;
  value: string;
  choices: { value: string; description: string }[];
}

// ---- One conversation ----

export interface ChatState {
  id: string;
  title: string;
  model: string;
  effort: string | null;
  efforts: string[];
  mode: AskMode;
  modes: { value: AskMode; label: string; description: string }[];
  /** How commands are held, in words. */
  safety: string;
  sandboxed: boolean;
  /** Dollars used by this conversation while it has been open, or null where the price is not known. */
  spent: number | null;
}

export interface DiffLine {
  sign: "+" | "-";
  text: string;
}

/** One thing the agent did. */
export interface Step {
  n: number;
  tool: string;
  verb: string;
  what: string;
  /** The file it read or changed, as the agent wrote it. */
  path?: string;
  diff?: DiffLine[];
  state: "running" | "ok" | "failed";
  output?: string;
  /** Pictures the step returned, such as a screenshot of a web page, base64-encoded. */
  pictures?: { mime: string; data: string }[];
}

export interface ReceiptView {
  result: "fail-first" | "proved" | "unverified";
  /** What shows that the work is right, or that nothing does, in one or two lines. */
  short: { label: string; text: string }[];
  /** The whole receipt, in the words the person chose in the settings. */
  rows: { label: string; lines: string[] }[];
  files: { path: string; status: "new" | "changed" | "removed"; added: number; removed: number }[];
  costUsd: number | null;
  seconds: number;
}

/**
 * What is shown, with one more piece of the answer being written, or with the end of it taken back. What the person typed
 * while it was written may stand in the middle of it: that stays, and the answer is taken back on both sides of it.
 */
export function withDelta<T extends { kind: string }>(shown: T[], delta: { text: string; back?: number }): (T | { kind: "text"; text: string })[] {
  const all: (T | { kind: "text"; text: string })[] = [...shown];
  const textAt = (i: number) => (all[i]?.kind === "text" ? (all[i] as { text: string }).text : undefined);
  const put = (i: number, text: string) => all.splice(i, 1, ...(text ? [{ kind: "text" as const, text }] : []));
  let back = delta.back ?? 0;
  for (let i = all.length - 1; i >= 0 && back > 0; i--) {
    const text = textAt(i);
    if (text === undefined && all[i]!.kind !== "user" && all[i]!.kind !== "said") break;
    if (text === undefined) continue;
    put(i, text.slice(0, Math.max(0, text.length - back)));
    back -= text.length;
  }
  const end = textAt(all.length - 1);
  if (end !== undefined) put(all.length - 1, end + delta.text);
  else if (delta.text) all.push({ kind: "text", text: delta.text });
  return all;
}

/** What has been said and done, in order. A saved conversation is turned back into these. */
export type Item =
  | { kind: "user"; text: string; waiting?: boolean }
  | { kind: "text"; text: string }
  | { kind: "step"; step: Step }
  | { kind: "note"; text: string; tone: "quiet" | "warning" | "error" }
  | { kind: "receipt"; receipt: ReceiptView };

export interface AskView {
  id: number;
  /** "question" is the agent asking something of its own; every other kind asks for a yes. */
  kind: "command" | "change" | "note" | "outside" | "site" | "question";
  title: string;
  /** The command, address, note or question itself. */
  body: string;
  /** What it does in everyday words, looked up from the command and never the model's own account. */
  plain: string[];
  why: string;
  diff?: DiffLine[];
  /** The command prefix or site that can be allowed from now on. */
  remember?: string;
  canStopAsking: boolean;
  /** The agent's suggested answers, for a question. */
  options: string[];
}

export type AskAnswer = { choice: "yes" | "remember" | "session" | "no" } | { choice: "instead"; text: string } | { choice: "option"; text: string };

export interface HistoryPoint {
  id: number;
  label: string;
  time: string;
  /** False when only the files can go back. */
  conversation: boolean;
}

/**
 * The agent's browser tool wants something done on the web page an app shows beside the conversation. Sent only when
 * the chat was started with --browser-panel. The app answers each one with `pageReply`. "show" puts the page in front
 * of the person and makes it ready, "command" is one command of the Chrome DevTools Protocol for that page, and
 * "close" means the agent is done with the page, which stays open for the person.
 */
export type PageRequest = { id: number } & ({ do: "show" } | { do: "command"; method: string; params: Record<string, unknown> } | { do: "close" });

export type ChatEvent =
  | { type: "ready"; state: ChatState; items: Item[] }
  | { type: "state"; state: ChatState }
  | { type: "item"; item: Item }
  /**
   * More of the answer being written. `back` characters are taken off the end of what was shown first: the connection
   * dropped in the middle of the answer, and it is written again from the start.
   */
  | { type: "delta"; text: string; back?: number }
  | { type: "step"; step: Step }
  | { type: "plan"; steps: { mark: " " | "~" | "x"; text: string }[] }
  | { type: "activity"; text: string }
  | { type: "ask"; ask: AskView }
  /** The question is gone: it was answered, or the work was stopped. */
  | { type: "asked"; id: number }
  | { type: "working"; since: number }
  | { type: "idle"; status: string }
  | ({ type: "page" } & PageRequest)
  /** The conversation could not be opened at all. */
  | { type: "failed"; message: string };

export interface ChatMethods {
  /** Starts work, or adds to the work in progress when the agent is already busy. */
  send: { params: { text: string }; result: null };
  stop: { params: undefined; result: null };
  answer: { params: { id: number; answer: AskAnswer }; result: null };
  setMode: { params: { mode: AskMode }; result: null };
  setModel: { params: { model: string }; result: null };
  setEffort: { params: { level: string | null }; result: null };
  models: { params: undefined; result: string[] };
  history: { params: undefined; result: { points: HistoryPoint[]; note?: string } };
  /** Puts the folder and the conversation back to just before a message was sent. Returns that message. */
  goBack: { params: { point: number }; result: { text: string; lines: string[]; conversation: boolean } };
  undo: { params: undefined; result: { title: string; lines: string[] } | null };
  redo: { params: undefined; result: { title: string; lines: string[] } | null };
  /** The answer to a `page` event. An error in words when it could not be done. */
  pageReply: { params: { id: number; result?: Record<string, unknown>; error?: string }; result: null };
  /** Something the page reported by itself, as the DevTools protocol names it: a console line, a finished load. */
  pageEvent: { params: { method: string; params: Record<string, unknown> }; result: null };
  /** The person takes the page over, or hands it back. While they have it the agent's next action on it waits. */
  pageHold: { params: { held: boolean }; result: null };
  /** Writes the session as one web page and returns its path. */
  replay: { params: { path: string }; result: string };
}

export type Params<M, K extends keyof M> = M[K] extends { params: infer P } ? P : never;
export type Result<M, K extends keyof M> = M[K] extends { result: infer R } ? R : never;
