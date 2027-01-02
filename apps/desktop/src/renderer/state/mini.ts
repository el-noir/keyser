// What the small window is told: the chat that most needs a look, in a few words and lines. It is worked out here, in the
// main window's page, which has the conversations. The main process decides when the small window is on screen.
import type { MiniState } from "@shared/api.ts";
import { duration, nameOf, printed } from "@/lib/words.ts";
import { useApp } from "./app.ts";
import { answer, chatNow, send, useChats, type Chat } from "./chats.ts";
import { inProject } from "./live.ts";
import { setLook, useLook } from "./look.ts";
import { kindOf } from "./transcript.ts";

const DOING: Record<string, string> = {
  read: "Reading", edit: "Editing", write: "Writing", search: "Searching for", bash: "Running", job: "Running", web_search: "Searching the web for", web_fetch: "Reading", browser: "In the browser:",
  task: "Handing to a helper:", todo: "Planning", remember: "Noting", lsp: "Checking", skill: "Using", ask: "Asking",
};
/** How long a finished piece of work stays on show. */
const LINGER = 8000;
const FIT = 3;

type Phase = MiniState["phase"];

/** Characters that do not show, or that change the order in which the others are read. */
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

/**
 * Whether a yes can be given from the small window: only to a command or a site, which can be judged from its words,
 * only when nothing about it calls for care, and only when every character of it shows as what it is. Everything else
 * is answered in the main window, which has the cautions and the other choices.
 */
export const quick = (ask: { kind: string; body: string; plain: string[] }) =>
  (ask.kind === "command" || ask.kind === "site") && ask.body.trim() !== "" && !UNSEEN.test(ask.body) && !ask.plain.some((line) => /^\s*careful/i.test(line));

/** The first line of an answer as plain words, without the marks that shape it on the page. */
export const opening = (answer: string) =>
  (answer.split("\n").find((line) => /[\p{L}\p{N}]/u.test(line) && !/^\s*(```|~~~|\|)/.test(line)) ?? "").replace(/^\s*(#+|[-*>]|\d+\.)\s+/, "").replace(/(\*\*|__|`)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").trim().slice(0, 200);

/** What one chat has to show. `now` decides whether work that ended is still news. */
export function miniOf(chat: Chat, now: number): Pick<MiniState, "phase" | "headline" | "subject" | "kind" | "since" | "steps" | "lines" | "until" | "ask" | "changed" | "proved"> {
  const { talk } = chat;
  const turn = talk.turns.at(-1);
  const steps = turn?.blocks.flatMap((b) => (b.kind === "steps" ? b.steps : [])) ?? [];
  const ask = talk.asks[0];
  // A yes to a command or a site can be given where all of it can be read. A change to a file needs its lines seen.
  if (ask) return { phase: "asking", headline: ask.kind === "question" ? "Keyser has a question" : "Keyser needs your yes", subject: `${ask.title} ${ask.body}`.trim(), kind: "ask", since: talk.since, steps: steps.length, lines: [], ask: { id: ask.id, title: ask.title, body: ask.body, quick: quick(ask) } };
  if (talk.since !== null) {
    const step = steps.at(-1);
    const running = step?.state === "running";
    const answering = !running && turn?.blocks.at(-1)?.kind === "text";
    const path = running && step.path ? inProject(step.path) : "";
    const headline = talk.activity || (running ? DOING[step.tool] ?? step.verb : answering ? "Writing the answer" : "Thinking");
    const lines: MiniState["lines"] = !step || answering ? []
      : step.diff?.length ? step.diff.slice(-FIT).map((row) => ({ sign: row.sign, text: row.text }))
      : step.tool === "bash" || step.tool === "job" ? [{ sign: "$" as const, text: step.what }, ...printed(step.output ?? "").split("\n").filter((l) => l.trim()).slice(-(FIT - 1)).map((text) => ({ sign: " " as const, text }))]
      : [];
    return { phase: "working", headline, subject: running && !talk.activity ? (path ? nameOf(path) : step.what) : "", kind: step && !answering ? kindOf(step.tool) : "think", since: talk.since, steps: steps.length, lines };
  }
  if (turn?.ended !== undefined && now - turn.ended < LINGER) {
    // What came of it: the answer's opening words, and how much was changed. What was asked is already in the chat's name.
    const last = turn.blocks.at(-1);
    const edits = steps.filter((s) => s.path && s.diff?.length);
    const sign = (of: string) => edits.reduce((n, s) => n + s.diff!.filter((row) => row.sign === of).length, 0);
    const changed = edits.length ? { changed: { files: new Set(edits.map((s) => s.path)).size, added: sign("+"), removed: sign("-") } } : {};
    return { phase: "done", headline: turn.seconds !== undefined ? `Done in ${duration(turn.seconds)}` : "Done", subject: (last?.kind === "text" && opening(last.text)) || turn.asked, kind: "done", since: null, steps: steps.length, lines: [], until: turn.ended + LINGER, ...changed, ...(turn.receipt && turn.receipt.result !== "unverified" ? { proved: true } : {}) };
  }
  return { phase: "idle", headline: "Ready", subject: "", kind: "think", since: null, steps: 0, lines: [] };
}

const RANK: Record<Phase, number> = { asking: 0, working: 1, done: 2, idle: 3 };

/**
 * The chat to show: a question before work under way. Among chats that are equally pressing it is the one the person
 * turned the small window to, and otherwise the chat in front.
 */
export function pickMini(chats: Chat[], active: string, now: number, chosen = "") {
  const first = (key: string, a: Chat, b: Chat) => Number(b.key === key) - Number(a.key === key);
  return chats.map((chat) => ({ chat, view: miniOf(chat, now) })).sort((a, b) => RANK[a.view.phase] - RANK[b.view.phase] || (chosen && RANK[a.view.phase] < RANK.done ? first(chosen, a.chat, b.chat) : 0) || first(active, a.chat, b.chat))[0];
}

/** The chat after the one on show, among those as pressing as it is. The same chat when there is no other. */
export function nextMini(chats: Chat[], shown: string, now: number) {
  const at = chats.find((c) => c.key === shown);
  if (!at) return shown;
  const phase = miniOf(at, now).phase;
  const alike = chats.filter((c) => miniOf(c, now).phase === phase);
  return alike[(alike.indexOf(at) + 1) % alike.length]!.key;
}

let sent = "";
let queued = false;
/** The chat the person turned the small window to, and the one it shows now. */
let chosen = "";
let shown = "";

function tell() {
  queued = false;
  const app = useApp.getState();
  const { chats, order, active } = useChats.getState();
  const look = useLook.getState();
  const now = Date.now();
  const busy = app.project ? order.filter((key) => chats[key] && ["asking", "working"].includes(miniOf(chats[key]!, now).phase)) : [];
  const open = order.flatMap((key) => (chats[key] ? [chats[key]] : []));
  // The choice holds while the chosen chat is at work. After that the chat in front is the one to show again.
  if (chosen && !busy.includes(chosen)) chosen = "";
  const found = app.project ? pickMini(open, active, now, chosen) : undefined;
  shown = found?.chat.key ?? "";
  const pressing = found && (found.view.phase === "asking" || found.view.phase === "working");
  const state: MiniState = {
    chat: found?.chat.engine ?? "", title: found?.chat.title ?? "", project: app.project?.name ?? "",
    ...(found?.view ?? { phase: "idle" as const, headline: "Ready", subject: "", kind: "think", since: null, steps: 0, lines: [] }),
    ...(app.project && chats[active] ? { front: { chat: chats[active].engine ?? "", title: chats[active].title } } : {}),
    others: busy.filter((key) => key !== found?.chat.key).length,
    next: !!pressing && nextMini(open, shown, now) !== shown,
    dark: app.dark, accent: look.accent, motion: look.motion, pinned: look.pinned && !!app.project, away: look.mini,
  };
  const text = JSON.stringify(state);
  if (text === sent) return;
  sent = text;
  void window.keyser.call("mini", { state }).catch(() => {});
}

/**
 * Keeps the small window told. Many changes in a row are told once, at the end of the piece of work that made them.
 * No timer is used: a window that is out of sight gets its timers late, and that is exactly when this matters. For the
 * same reason the main process, not this page, notices when finished work stops being news.
 */
export function watchMini() {
  const soon = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(tell);
  };
  useChats.subscribe((now, was) => {
    // Going to another chat in the main window is a choice too, and the later one.
    if (now.active !== was.active) chosen = "";
    soon();
  });
  useLook.subscribe(soon);
  useApp.subscribe((now, was) => {
    if (now.project !== was.project || now.dark !== was.dark) soon();
  });
  window.keyser.on("miniClosed", () => setLook({ pinned: false }));
  window.keyser.on("miniNext", () => {
    const { chats, order } = useChats.getState();
    chosen = nextMini(order.flatMap((key) => (chats[key] ? [chats[key]] : [])), shown, Date.now());
    soon();
  });
  window.keyser.on("miniSay", ({ chat, text }) => {
    // For the chat the small window named, and only when it is free: with a question open the words would be taken as
    // its answer. A chat that is still opening keeps them until it is ready.
    const found = Object.values(useChats.getState().chats).find((c) => (c.engine ?? "") === chat) ?? (chat ? undefined : chatNow());
    if (found && !found.talk.asks.length && found.talk.since === null) void send(found, text);
  });
  window.keyser.on("miniAnswer", ({ chat, id, body, yes }) => {
    // The question may have been answered in the main window meanwhile. Then there is nothing to pass on.
    const found = Object.values(useChats.getState().chats).find((c) => c.engine === chat);
    const open = found?.talk.asks[0];
    if (found && open && open.id === id && open.body === body) void answer(found, id, { choice: yes ? "yes" : "no" });
  });
  soon();
}
