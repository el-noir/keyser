// What is open beside the chat. The layout itself, with its tabs, splits and dragging, belongs to the Workspace component.
import type { TabNode, TabsetNode, WorkspaceImperativeHandle, WorkspaceModel, WorkspaceNode } from "react-resizable-panels";
import { create } from "zustand";
import { nameOf } from "@/lib/words.ts";
import { useFiles } from "./files.ts";

export type Pane =
  | { kind: "file"; path: string; /** Shows what changed since the last commit. */ changes: boolean }
  | { kind: "terminal" }
  | { kind: "browser"; url: string; /** The agent works in this page. It keeps sign-ins of its own. */ agent?: boolean }
  | { kind: "changes" };

type Tab = TabNode<Pane>;
type Set = TabsetNode<Pane>;
export type Layout = WorkspaceModel<Pane>;

interface PanesState {
  /** The layout as it is now, or null when nothing is open. */
  layout: Layout | null;
  reset: (layout?: Layout | null) => void;
  attach: (handle: WorkspaceImperativeHandle<Pane> | null) => void;
  moved: (layout: Layout) => void;
  openFile: (path: string, changes?: boolean) => void;
  openTerminal: () => void;
  /** Returns the new pane's id. */
  openBrowser: (url?: string, agent?: boolean) => string;
  select: (id: string) => void;
  openChanges: () => void;
  update: (id: string, pane: Pane, title?: string) => void;
  close: (id: string) => void;
  /** The tab being used, by id. */
  current: () => string | undefined;
}

export const setsOf = (node: WorkspaceNode<Pane>): Set[] => (node.type === "tabset" ? [node] : node.children.flatMap(setsOf));
export const tabsOf = (layout: Layout | null): Tab[] => (layout ? setsOf(layout.root).flatMap((s) => s.tabs) : []);

const has = (set: Set, kind: Pane["kind"]) => set.tabs.some((t) => t.data.kind === kind);

/** Where a new pane goes: with its own kind, else beside what is there if that has room for two, with terminals along the bottom. */
export function placeFor(kind: Pane["kind"], sets: Set[], active: string | undefined, wide: (id: string) => boolean): Parameters<WorkspaceImperativeHandle<Pane>["addTab"]>[1] {
  const own = sets.filter((s) => has(s, kind));
  const mine = own.find((s) => s.id === active) ?? own[0];
  if (mine) return { tabsetId: mine.id };
  const big = sets.filter((s) => !has(s, "terminal"));
  const near = big.find((s) => s.id === active) ?? big[big.length - 1];
  if (kind === "terminal") return near ? { target: { tabsetId: near.id, region: "bottom" }, size: "264px" } : {};
  if (near) return wide(near.id) ? { target: { tabsetId: near.id, region: "right" } } : { tabsetId: near.id };
  return sets[0] ? { target: { tabsetId: sets[0].id, region: "top" }, size: 65 } : {};
}

let handle: WorkspaceImperativeHandle<Pane> | null = null;
let made = 0;

export const usePanes = create<PanesState>((set, get) => {
  const add = (tab: Tab) => {
    if (!handle) return set({ layout: { version: 1, root: { type: "tabset", id: "main", tabs: [tab], selectedId: tab.id } } });
    const wide = (id: string) => (document.querySelector(`[data-tabset-id="${CSS.escape(id)}"]`)?.clientWidth ?? 0) > 700;
    handle.addTab(tab, placeFor(tab.data.kind, setsOf(handle.getModel().root), handle.getActiveTabsetId(), wide));
  };
  return {
    layout: null,
    reset: (layout = null) => {
      set({ layout: null });
      if (layout) queueMicrotask(() => set({ layout }));
    },
    attach: (h) => void (handle = h),
    moved: (layout) => {
      set({ layout: tabsOf(layout).length ? layout : null });
    },
    openFile: (path, changes = false) => {
      const id = `file:${path}`;
      const there = tabsOf(get().layout).find((t) => t.id === id);
      if (there && handle) {
        if (changes && there.data.kind === "file" && !there.data.changes) handle.updateTab(id, { data: { ...there.data, changes } });
        handle.selectTab(id);
      } else add({ id, title: nameOf(path), data: { kind: "file", path, changes } });
      useFiles.getState().show(path);
    },
    openTerminal: () => add({ id: `terminal:${Date.now()}-${++made}`, title: "Terminal", data: { kind: "terminal" } }),
    openBrowser: (url = "", agent = false) => {
      const id = `browser:${Date.now()}-${++made}`;
      add({ id, title: agent ? "Keyser's browser" : "Browser", data: { kind: "browser", url, ...(agent ? { agent } : {}) } });
      return id;
    },
    select: (id) => handle?.selectTab(id),
    openChanges: () => (tabsOf(get().layout).some((t) => t.id === "changes") ? handle?.selectTab("changes") : add({ id: "changes", title: "Changes", data: { kind: "changes" } })),
    update: (id, data, title) => handle?.updateTab(id, { data, ...(title ? { title } : {}) }),
    close: (id) => handle?.closeTab(id),
    current: () => {
      const sets = get().layout ? setsOf(get().layout!.root) : [];
      return (sets.find((s) => s.id === handle?.getActiveTabsetId()) ?? sets[0])?.selectedId;
    },
  };
});
