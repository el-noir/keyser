// Remembers, for each project, what was open. Terminals are not brought back: what ran in them is gone.
import { normalizeWorkspaceModel } from "react-resizable-panels";
import { useApp, type Dock } from "./app.ts";
import { useChats } from "./chats.ts";
import { tabsOf, usePanes, type Pane } from "./panes.ts";
import { emptyTalk } from "./transcript.ts";

interface Saved {
  dock: Dock;
  chats: { session: string; title: string }[];
  active: number;
  panes: unknown;
}

const key = (root: string) => `project:${root}`;

export function restore(root: string) {
  let saved: Partial<Saved> = {};
  try {
    saved = JSON.parse(localStorage.getItem(key(root)) ?? "{}") as Partial<Saved>;
  } catch {
    // Damaged. The project opens as if for the first time.
  }
  if (saved.dock !== undefined) useApp.setState({ dock: saved.dock });
  const panes = normalizeWorkspaceModel<Pane>(saved.panes, { mapTab: (tab) => (tab.data?.kind && tab.data.kind !== "terminal" ? tab : null) });
  if (panes && tabsOf(panes).length) usePanes.getState().reset(panes);
  const chats = useChats.getState();
  const old = saved.chats ?? [];
  if (!old.length) return chats.open();
  // Only the chat being looked at starts its program. The others wait until their tab is chosen.
  const made = old.map(({ session, title }, i) => ({ key: `r${i}`, engine: null, session, title, draft: "" }));
  useChats.setState({ chats: Object.fromEntries(made.map((c) => [c.key, { ...c, talk: emptyTalk() }])), order: made.map((c) => c.key) });
  chats.select(made[Math.min(saved.active ?? 0, made.length - 1)]!.key);
}

export function watchLayout() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    const { project, dock } = useApp.getState();
    if (!project) return;
    const { chats, order, active } = useChats.getState();
    // A chat with nothing said in it has nothing to come back to.
    const kept = order.map((k) => chats[k]!).filter((c) => (c.talk.state ? c.talk.turns.length : c.session));
    const saved: Saved = { dock, chats: kept.map((c) => ({ session: c.talk.state?.id ?? c.session!, title: c.title })), active: Math.max(0, kept.findIndex((c) => c.key === active)), panes: usePanes.getState().layout };
    localStorage.setItem(key(project.root), JSON.stringify(saved));
  };
  // Not put off again by every change: while an answer is being written the changes never stop coming.
  const later = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      save();
    }, 400);
  };
  // Closing the window must not lose what changed in its last moments.
  addEventListener("pagehide", save);
  useApp.subscribe(later);
  useChats.subscribe(later);
  usePanes.subscribe(later);
}
