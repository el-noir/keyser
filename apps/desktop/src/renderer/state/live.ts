// Where the agent is working right now, so the rest of the window can show it: the files tree marks the file, and the
// panes open what it changes when the person has asked to follow along.
import { create } from "zustand";
import type { ChatEvent } from "@protocol/messages.ts";
import { useApp } from "./app.ts";
import { useFiles } from "./files.ts";
import { useLook } from "./look.ts";
import { usePanes } from "./panes.ts";

export type Touch = "read" | "edit";

/** A path as the tree names it, when it is inside the project. */
export function inProject(path: string): string | undefined {
  const root = useApp.getState().project?.root.replaceAll("\\", "/") ?? "";
  const p = path.replaceAll("\\", "/").replace(/^\.\//, "");
  if (p.startsWith(`${root}/`)) return p.slice(root.length + 1);
  return /^(\/|[a-z]:|\.\.(\/|$))/i.test(p) ? undefined : p;
}

/** How long a file stays marked after the agent is done with it, so that a quick step can still be seen. */
const LINGER = 1400;

export const useLive = create<{ files: Record<string, Touch> }>(() => ({ files: {} }));
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function mark(path: string, touch: Touch | null) {
  clearTimeout(timers.get(path));
  timers.delete(path);
  useLive.setState((s) => {
    if (touch) return s.files[path] === touch ? s : { files: { ...s.files, [path]: touch } };
    const { [path]: _, ...files } = s.files;
    return { files };
  });
}

export function forgetLive() {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  useLive.setState({ files: {} });
}

/** Takes what a chat's program reports. `watched` is the chat the person is looking at: only that one moves the panes. */
export function followWork(event: ChatEvent, watched: boolean) {
  const step = event.type === "item" && event.item.kind === "step" ? event.item.step : event.type === "step" ? event.step : undefined;
  if (event.type === "idle" || event.type === "failed") return forgetLive();
  const touch: Touch | undefined = step?.tool === "read" ? "read" : step?.tool === "edit" || step?.tool === "write" ? "edit" : undefined;
  const path = step?.path && inProject(step.path);
  if (!step || !touch || !path) return;
  const { follow } = useLook.getState();
  if (step.state === "running") {
    mark(path, touch);
    // The folders above it open, so the mark can be seen in the tree.
    if (follow && watched && event.type === "item") useFiles.getState().show(path);
    return;
  }
  timers.set(path, setTimeout(() => mark(path, null), LINGER));
  if (follow && watched && touch === "edit" && step.state === "ok" && !useApp.getState().settings) usePanes.getState().openFile(path, true);
}
