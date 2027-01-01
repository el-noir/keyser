// Remembers, for each project, what was open and what was typed and not sent. Terminals are not brought back: what ran
// in them is gone. The main process keeps it in a file, so that it is there after a crash or a power cut as well.
import { normalizeWorkspaceModel } from "react-resizable-panels";
import { bringBack, edited, unsavedText, type Edit } from "@/features/editor/models.ts";
import { useApp, type Dock } from "./app.ts";
import { useChats } from "./chats.ts";
import { tabsOf, usePanes, type Pane } from "./panes.ts";
import { emptyTalk } from "./transcript.ts";

interface Saved {
  dock: Dock;
  chats: { session?: string; title: string; /** Typed and not sent. */ draft?: string }[];
  active: number;
  panes: unknown;
  /** Files that were typed in and not saved, by path. */
  edits?: Record<string, Edit>;
}

/** Writing it down takes the disk a moment, and while an answer is being written the changes never stop coming. */
const EVERY_MS = 500;
let made = 0;

/** Where earlier versions kept it. Read once more, the first time a project is opened with this one. */
function before(root: string): unknown {
  const key = `project:${root}`;
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}");
  } catch {
    return {};
  } finally {
    localStorage.removeItem(key);
  }
}

const isText = (x: unknown): x is string => typeof x === "string";

/** What was saved, as far as it makes sense. What is damaged is left out, and the rest still comes back. */
function read(given: unknown): Partial<Saved> {
  const saved = (typeof given === "object" && given !== null ? given : {}) as Partial<Saved>;
  const chats = (Array.isArray(saved.chats) ? saved.chats : []).flatMap((c: Partial<Saved["chats"][number]> | null) => {
    if (!c || (!isText(c.session) && !isText(c.draft))) return [];
    return [{ title: isText(c.title) ? c.title : "New chat", ...(isText(c.session) ? { session: c.session } : {}), ...(isText(c.draft) ? { draft: c.draft } : {}) }];
  });
  return { ...(saved.dock === null || saved.dock === "files" || saved.dock === "history" ? { dock: saved.dock } : {}), chats, active: Number(saved.active) || 0, panes: saved.panes, edits: typeof saved.edits === "object" && saved.edits !== null ? saved.edits : {} };
}

/** `running` are chats that an earlier page of this window was watching when it crashed or was loaded again. */
export function restore(root: string, kept: unknown, running: { session: string; title: string }[]) {
  const saved = read(kept ?? before(root));
  bringBack(saved.edits!);
  if (saved.dock !== undefined) useApp.setState({ dock: saved.dock });
  try {
    const panes = normalizeWorkspaceModel<Pane>(saved.panes, { mapTab: (tab) => (tab.data?.kind && tab.data.kind !== "terminal" ? tab : null) });
    if (panes && tabsOf(panes).length) usePanes.getState().reset(panes);
  } catch {
    // Damaged. The panes open as if for the first time.
  }
  const chats = useChats.getState();
  const old = [...saved.chats!, ...running.filter((r) => !saved.chats!.some((c) => c.session === r.session))];
  if (!old.length) return chats.open();
  // Only the chat being looked at starts its program. The others wait until their tab is chosen, unless they run already.
  const opened = old.map(({ session, title, draft = "" }: Saved["chats"][number]) => ({ key: `r${++made}`, engine: null, ...(session ? { session } : {}), title, draft }));
  useChats.setState({ chats: Object.fromEntries(opened.map((c) => [c.key, { ...c, talk: emptyTalk() }])), order: opened.map((c) => c.key) });
  for (const c of opened) if (running.some((r) => r.session === c.session)) chats.select(c.key);
  chats.select((opened[saved.active!] ?? opened[0]!).key);
}

/** Writes it down now. `closing` when the person was asked about what is not saved, and let it go. */
export let saveLayout: (closing?: boolean) => void = () => {};

export function watchLayout() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = "";
  const save = (saveLayout = (closing = false) => {
    const { project, dock } = useApp.getState();
    if (!project) return;
    const { chats, order, active } = useChats.getState();
    // A chat with nothing said or typed in it has nothing to come back to.
    const open = order.map((k) => {
      const c = chats[k]!;
      const session = (c.talk.state ? c.talk.turns.length && c.talk.state.id : c.session) || undefined;
      const draft = [c.early, c.draft].filter(Boolean).join("\n");
      return { key: k, title: c.title, ...(session ? { session } : {}), ...(draft ? { draft } : {}) };
    }).filter((c) => c.session || c.draft);
    const layout: Saved = { dock, chats: open.map(({ key: _, ...c }) => c), active: Math.max(0, open.findIndex((c) => c.key === active)), panes: usePanes.getState().layout, edits: unsavedText(closing) };
    const now = JSON.stringify([project.root, layout]);
    if (now === last) return;
    last = now;
    void window.keyser.call("saveLayout", { root: project.root, layout }).catch(() => {});
  });
  // Not put off again by every change, as it would never happen in the middle of work.
  const later = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      save();
    }, EVERY_MS);
  };
  // Closing the window must not lose what changed in its last moments.
  addEventListener("pagehide", () => save(true));
  edited.add(later);
  useApp.subscribe(later);
  const said = (chats: ReturnType<typeof useChats.getState>["chats"]) => Object.values(chats).filter((c) => c.talk.turns.length).length;
  useChats.subscribe((now, before) => {
    // A tab that comes or goes, and a first message on its way, are written down at once: what was typed has become a
    // conversation, and must not come back as words that were never sent.
    if (now.order.length && (now.order !== before.order || (now.chats !== before.chats && said(now.chats) !== said(before.chats)))) save();
    later();
  });
  usePanes.subscribe(later);
}
