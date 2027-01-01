// What the small window is told: the chat that most needs a look, in a few words and lines. It is worked out here, in the
// main window's page, which has the conversations. The main process decides when the small window is on screen.
import type { MiniState } from "@shared/api.ts";
import { duration, nameOf, printed } from "@/lib/words.ts";
import { useApp } from "./app.ts";
import { useChats, type Chat } from "./chats.ts";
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

/** What one chat has to show. `now` decides whether work that ended is still news. */
export function miniOf(chat: Chat, now: number): Pick<MiniState, "phase" | "headline" | "subject" | "kind" | "since" | "steps" | "lines"> {
  const { talk } = chat;
  const turn = talk.turns.at(-1);
  const steps = turn?.blocks.flatMap((b) => (b.kind === "steps" ? b.steps : [])) ?? [];
  const ask = talk.asks[0];
  if (ask) return { phase: "asking", headline: ask.kind === "question" ? "Keyser has a question" : "Keyser needs your yes", subject: `${ask.title} ${ask.body}`.trim(), kind: "ask", since: talk.since, steps: steps.length, lines: [] };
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
  if (turn?.ended !== undefined && now - turn.ended < LINGER) return { phase: "done", headline: turn.seconds !== undefined ? `Done in ${duration(turn.seconds)}` : "Done", subject: turn.asked, kind: "done", since: null, steps: steps.length, lines: [] };
  return { phase: "idle", headline: "Ready", subject: "", kind: "think", since: null, steps: 0, lines: [] };
}

const RANK: Record<Phase, number> = { asking: 0, working: 1, done: 2, idle: 3 };

/** The chat to show: a question before work under way, and the chat in front when nothing tells them apart. */
export function pickMini(chats: Chat[], active: string, now: number) {
  return chats.map((chat) => ({ chat, view: miniOf(chat, now) })).sort((a, b) => RANK[a.view.phase] - RANK[b.view.phase] || Number(b.chat.key === active) - Number(a.chat.key === active))[0];
}

let sent = "";
let timer: ReturnType<typeof setTimeout> | undefined;
/** Looks again once finished work has stopped being news. Apart from `timer`, so it never holds back what is new. */
let later: ReturnType<typeof setTimeout> | undefined;

function tell() {
  timer = undefined;
  clearTimeout(later);
  later = undefined;
  const app = useApp.getState();
  const { chats, order, active } = useChats.getState();
  const look = useLook.getState();
  const now = Date.now();
  const found = app.project ? pickMini(order.flatMap((key) => (chats[key] ? [chats[key]] : [])), active, now) : undefined;
  const state: MiniState = {
    chat: found?.chat.engine ?? "", title: found?.chat.title ?? "", project: app.project?.name ?? "",
    ...(found?.view ?? { phase: "idle" as const, headline: "Ready", subject: "", kind: "think", since: null, steps: 0, lines: [] }),
    dark: app.dark, accent: look.accent, motion: look.motion, pinned: look.pinned && !!app.project, away: look.mini,
  };
  // Work that has just ended stops being news a little later, with nothing else happening to say so.
  if (state.phase === "done") later = setTimeout(tell, LINGER);
  const text = JSON.stringify(state);
  if (text === sent) return;
  sent = text;
  void window.keyser.call("mini", { state }).catch(() => {});
}

/** Keeps the small window told. Many changes in a row are told once. */
export function watchMini() {
  const soon = () => void (timer ??= setTimeout(tell, 90));
  useChats.subscribe(soon);
  useLook.subscribe(soon);
  useApp.subscribe((now, was) => {
    if (now.project !== was.project || now.dark !== was.dark) soon();
  });
  window.keyser.on("miniClosed", () => setLook({ pinned: false }));
  soon();
}
