// How the window looks and moves, as the person set it: the accent colour, how much movement, and whether the panes
// follow the agent's work. Kept on this computer, apart from everything about the agent.
import { create } from "zustand";

export const ACCENTS = ["ember", "ocean", "night", "mint", "rose", "mono"] as const;
export type Accent = (typeof ACCENTS)[number];
/** `calm` keeps movement that explains a change and drops what only decorates. */
export type Motion = "full" | "calm" | "off";

interface Look {
  accent: Accent;
  motion: Motion;
  /** Files the agent changes open beside the chat as it works. */
  follow: boolean;
  /** The small window comes up by itself while Keyser works and its own window is out of sight. */
  mini: boolean;
  /** The small window was opened by hand, and stays until it is closed. Not kept between starts. */
  pinned: boolean;
}

const KEY = "keyser.look";
const START: Look = { accent: "ember", motion: "full", follow: true, mini: true, pinned: false };

/** What was saved, with anything unknown put back to how it starts. */
export function readLook(saved: string | null): Look {
  try {
    const found = JSON.parse(saved ?? "{}") as Partial<Look>;
    return {
      accent: ACCENTS.includes(found.accent as Accent) ? found.accent! : START.accent,
      motion: found.motion === "calm" || found.motion === "off" ? found.motion : START.motion,
      follow: typeof found.follow === "boolean" ? found.follow : START.follow,
      mini: typeof found.mini === "boolean" ? found.mini : START.mini,
      pinned: false,
    };
  } catch {
    return START;
  }
}

function show({ accent, motion }: Look) {
  const root = document.documentElement;
  root.dataset.accent = accent;
  root.dataset.motion = motion;
}

export const useLook = create<Look>(() => readLook(typeof localStorage === "undefined" ? null : localStorage.getItem(KEY)));

let pointer = { x: 0, y: 0 };
if (typeof addEventListener !== "undefined") addEventListener("pointerdown", (e: PointerEvent) => void (pointer = { x: e.clientX, y: e.clientY }), true);

/**
 * Makes a change to the whole window's colours spread out in a circle from where the person last pressed. Without
 * movement, or where the browser cannot do it, the change is simply made.
 */
export function spread(change: () => void) {
  const root = document.documentElement;
  const still = root.dataset.motion !== "full" || matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (still || typeof document.startViewTransition !== "function") return change();
  const { x, y } = pointer;
  const reach = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  void document.startViewTransition(change).ready.then(() => {
    root.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${reach}px at ${x}px ${y}px)`] }, { duration: 560, easing: "cubic-bezier(0.3, 0, 0.2, 1)", pseudoElement: "::view-transition-new(root)" });
  }).catch(() => {});
}

export function setLook(change: Partial<Look>) {
  const was = useLook.getState();
  useLook.setState(change);
  const now = useLook.getState();
  localStorage.setItem(KEY, JSON.stringify({ ...now, pinned: undefined }));
  // What is shown is read when it is shown, which can be a moment later, so a change made meanwhile is not undone.
  if (now.accent !== was.accent) spread(() => show(useLook.getState()));
  else show(now);
}

if (typeof document !== "undefined") show(useLook.getState());
