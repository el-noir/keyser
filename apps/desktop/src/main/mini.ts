// The small window: it stays above other apps and shows what Keyser is doing, for when its own window is out of sight.
// The main window's page says what to show. Whether it is on screen is decided here, where the windows are known.
import { join } from "node:path";
import { BrowserWindow, nativeTheme, screen } from "electron";
import type { MiniState } from "@shared/api.ts";
import { HOME } from "./page.ts";
import type { AppWindow } from "./window.ts";

const WIDTH = 380;
const HEIGHT = 156;
export const MINI_TITLE = "Keyser, small window";

interface Watched {
  state?: MiniState;
  /** The main window is hidden, made small or behind another app. */
  away: boolean;
  /** Put away by the person. It stays away until they have been back in the main window. */
  dismissed: boolean;
}

const watched = new Map<AppWindow, Watched>();
let mini: BrowserWindow | undefined;
let loaded = false;
let owner: AppWindow | undefined;
/** Where the person dragged it to, kept while the app runs. */
let place: { x: number; y: number } | undefined;
/** Set while the app itself asks something in a box of its own, which also takes the main window out of front. */
let quiet = 0;

export const hush = (on: boolean) => void (quiet += on ? 1 : -1);

/** Starts following a main window, so the small one can come up when it goes out of sight. */
export function watchWindow(w: AppWindow) {
  const mine: Watched = { away: false, dismissed: false };
  watched.set(w, mine);
  const gone = () => {
    if (quiet > 0) return;
    mine.away = true;
    settle();
  };
  const back = () => {
    mine.away = false;
    mine.dismissed = false;
    settle();
  };
  w.window.on("blur", () => {
    // Clicking the small window takes the main one out of front as well. That is no reason for it to change.
    if (mini && !mini.isDestroyed() && mini.isFocused()) return;
    gone();
  });
  w.window.on("hide", gone);
  w.window.on("minimize", gone);
  w.window.on("focus", back);
  w.window.on("closed", () => {
    watched.delete(w);
    settle();
  });
}

export function miniState(w: AppWindow, state: MiniState) {
  const mine = watched.get(w);
  if (!mine) return;
  mine.state = state;
  settle();
}

const wanted = ({ state, away, dismissed }: Watched) => !!state && (state.pinned || (state.away && away && !dismissed && state.phase !== "idle"));

function settle() {
  // The window whose work most needs a look: a question first, then work under way.
  const rank = (s: MiniState) => (s.phase === "asking" ? 0 : s.phase === "working" ? 1 : s.phase === "done" ? 2 : 3);
  const [next] = [...watched].filter(([w, mine]) => !w.window.isDestroyed() && wanted(mine)).sort((a, b) => rank(a[1].state!) - rank(b[1].state!));
  if (!next) {
    owner = undefined;
    if (mini && !mini.isDestroyed()) mini.destroy();
    mini = undefined;
    loaded = false;
    return;
  }
  owner = next[0];
  const state = next[1].state!;
  if (!mini || mini.isDestroyed()) open(state);
  else if (loaded) mini.webContents.send("event", "mini", { state });
}

function open(first: MiniState) {
  const area = screen.getPrimaryDisplay().workArea;
  const at = place ?? { x: area.x + area.width - WIDTH - 20, y: area.y + area.height - HEIGHT - 20 };
  loaded = false;
  const made = new BrowserWindow({
    ...at, width: WIDTH, height: HEIGHT, show: false, frame: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: true,
    title: MINI_TITLE, backgroundColor: (first.dark ?? nativeTheme.shouldUseDarkColors) ? "#161615" : "#f4f4f2",
    webPreferences: { preload: join(import.meta.dirname, "../preload/index.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  mini = made;
  made.setAlwaysOnTop(true, "floating");
  made.webContents.on("will-navigate", (event) => event.preventDefault());
  made.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  made.on("moved", () => {
    const [x = 0, y = 0] = made.getPosition();
    place = { x, y };
  });
  made.webContents.once("did-finish-load", () => {
    if (made.isDestroyed()) return;
    loaded = true;
    const now = owner && watched.get(owner)?.state;
    made.webContents.send("event", "mini", { state: now ?? first });
    // It must not take the keys away from whatever the person is typing in.
    made.showInactive();
  });
  void made.loadURL(`${HOME}#mini`);
}

/** The window the small one speaks for, when `contents` is the small window's page. */
export const miniOwner = (contents: Electron.WebContents): AppWindow | undefined => (mini && !mini.isDestroyed() && mini.webContents === contents ? owner : undefined);

/** Brings the main window to the chat the small window shows. */
export function miniFront(w: AppWindow) {
  const chat = watched.get(w)?.state?.chat;
  w.reveal();
  if (chat) w.tell("show", { chat });
}

export function miniClose(w: AppWindow) {
  const mine = watched.get(w);
  // One opened by hand is simply closed. One that came by itself stays away until the person has been back.
  if (mine && !mine.state?.pinned) mine.dismissed = true;
  if (mine?.state) mine.state = { ...mine.state, pinned: false };
  w.tell("miniClosed", {});
  settle();
}
