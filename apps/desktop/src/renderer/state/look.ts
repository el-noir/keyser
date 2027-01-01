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
}

const KEY = "keyser.look";
const START: Look = { accent: "ember", motion: "full", follow: true };

/** What was saved, with anything unknown put back to how it starts. */
export function readLook(saved: string | null): Look {
  try {
    const found = JSON.parse(saved ?? "{}") as Partial<Look>;
    return {
      accent: ACCENTS.includes(found.accent as Accent) ? found.accent! : START.accent,
      motion: found.motion === "calm" || found.motion === "off" ? found.motion : START.motion,
      follow: typeof found.follow === "boolean" ? found.follow : START.follow,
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

export function setLook(change: Partial<Look>) {
  useLook.setState(change);
  localStorage.setItem(KEY, JSON.stringify(useLook.getState()));
  show(useLook.getState());
}

if (typeof document !== "undefined") show(useLook.getState());
