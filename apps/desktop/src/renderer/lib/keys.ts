// Keyboard help shared by lists, menus and buttons.
import type { KeyboardEvent } from "react";

const MAC = navigator.platform.startsWith("Mac");

/** The key people hold for shortcuts: Command on a Mac, Ctrl elsewhere. */
export const held = (e: { ctrlKey: boolean; metaKey: boolean }) => (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);

export const shortcut = (key: string) => (MAC ? `⌘${key}` : `Ctrl+${key}`);

/** Moves the focus between the buttons inside an element with the arrow keys. */
export function arrows(e: KeyboardEvent<HTMLElement>) {
  const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
  if (!step || e.target instanceof HTMLInputElement) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
  const at = all.indexOf(document.activeElement as HTMLElement);
  all[(at + step + all.length) % all.length]?.focus();
  e.preventDefault();
}
