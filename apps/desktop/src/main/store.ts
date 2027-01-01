// The app's own small settings: the theme, the window's size and the folders opened lately. Everything about the agent
// is saved by the keyser program.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { app } from "electron";
import type { OnClose, ProjectInfo, Theme, Unfinished } from "@shared/api.ts";

interface Saved {
  theme: Theme;
  recent: string[];
  size: { width: number; height: number; maximized: boolean };
  /** The app version whose `keyser` command was last put in place for terminals, or "off" when the person removed it. */
  command: string;
  /** What closing a window does while the agent is working in it. */
  onClose: OnClose;
  /** Work that is going on right now. Whatever is still listed when the app starts was cut off in the middle. */
  working: Unfinished[];
  /** Work that was cut off, until the person has carried on with it or let it go. */
  cutOff: Unfinished[];
  /** Phones were turned on. The hub is then started with the app, so a phone finds it without a chat being opened first. */
  phone: boolean;
}

const unfinished = (found: unknown): Unfinished[] =>
  Array.isArray(found) ? found.filter((u): u is Unfinished => typeof u?.root === "string" && typeof u?.session === "string" && typeof u?.title === "string") : [];

const file = () => join(app.getPath("userData"), "app.json");
let saved: Saved | undefined;

export function load(): Saved {
  if (saved) return saved;
  let found: Partial<Saved> = {};
  try {
    found = JSON.parse(readFileSync(file(), "utf8")) as Partial<Saved>;
  } catch {
    // First start, or a damaged file. Nothing in it is worth stopping for.
  }
  const { width = 1440, height = 900, maximized = false } = found.size ?? {};
  saved = {
    theme: found.theme === "dark" || found.theme === "light" ? found.theme : "system",
    recent: Array.isArray(found.recent) ? found.recent.filter((r) => typeof r === "string") : [],
    size: { width: Number(width) || 1440, height: Number(height) || 900, maximized: maximized === true },
    command: typeof found.command === "string" ? found.command : "",
    onClose: found.onClose === "keep" || found.onClose === "stop" ? found.onClose : "ask",
    working: unfinished(found.working),
    cutOff: unfinished(found.cutOff),
    phone: found.phone === true,
  };
  return saved;
}

export function save(change: Partial<Saved>) {
  saved = { ...load(), ...change };
  mkdirSync(dirname(file()), { recursive: true });
  writeFileSync(`${file()}.new`, JSON.stringify(saved, null, 2));
  renameSync(`${file()}.new`, file());
}

export const describe = (root: string): ProjectInfo => ({ root, name: basename(root) || root });

export const recent = (): ProjectInfo[] => load().recent.filter((r) => existsSync(r)).map(describe);

export const remember = (root: string) => save({ recent: [root, ...load().recent.filter((r) => r !== root)].slice(0, 12) });

export const forget = (root: string) => save({ recent: load().recent.filter((r) => r !== root) });
