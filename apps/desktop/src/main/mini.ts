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
    // Clicking the small window takes the main one out of front as well, and on some systems the small one is not yet
    // in front at this moment. So it is looked at a little later, and only counts when the person is still away.
    setTimeout(() => {
      if (w.window.isDestroyed() || w.window.isFocused() || (mini && !mini.isDestroyed() && mini.isFocused())) return;
      gone();
    }, 150);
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

/** What to show now: finished work is news for a while, and after that nothing is running. */
const current = (state: MiniState): MiniState =>
  state.phase === "done" && state.until !== undefined && Date.now() >= state.until ? { ...state, phase: "idle", headline: "Ready", subject: "", kind: "think", lines: [], steps: 0 } : state;

const wanted = ({ state, away, dismissed }: Watched) => !!state && (state.pinned || (state.away && away && !dismissed && current(state).phase !== "idle"));

let expiry: ReturnType<typeof setTimeout> | undefined;

function settle() {
  // The window whose work most needs a look: a question first, then work under way.
  const rank = (s: MiniState) => ({ asking: 0, working: 1, done: 2, idle: 3 })[current(s).phase];
  const [next] = [...watched].filter(([w, mine]) => !w.window.isDestroyed() && wanted(mine)).sort((a, b) => rank(a[1].state!) - rank(b[1].state!));
  if (!next) {
    owner = undefined;
    const old = mini;
    mini = undefined;
    if (old && !old.isDestroyed()) old.destroy();
    loaded = false;
    return;
  }
  owner = next[0];
  const state = current(next[1].state!);
  // Looks again when finished work stops being news.
  clearTimeout(expiry);
  if (state.phase === "done" && state.until !== undefined) expiry = setTimeout(settle, Math.max(0, state.until - Date.now()) + 20);
  if (!mini || mini.isDestroyed()) raise(state);
  else if (loaded) mini.webContents.send("event", "mini", { state });
}

/** Makes the small window and shows it once its page is there. */
function raise(first: MiniState) {
  const area = screen.getPrimaryDisplay().workArea;
  // Where it was last left, as long as a screen is still there.
  const onScreen = place && screen.getAllDisplays().some(({ workArea: a }) => place!.x + WIDTH > a.x && place!.x < a.x + a.width && place!.y + HEIGHT > a.y && place!.y < a.y + a.height);
  const at = place && onScreen ? place : { x: area.x + area.width - WIDTH - 20, y: area.y + area.height - HEIGHT - 20 };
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
  const keepPlace = () => {
    const [x = 0, y = 0] = made.getPosition();
    place = { x, y };
  };
  made.on("moved", keepPlace);
  // Closed with the system's own keys instead of its button: that is the person putting it away too.
  made.on("close", () => {
    keepPlace();
    const w = owner;
    if (mini !== made || !w) return;
    mini = undefined;
    loaded = false;
    miniClose(w);
  });
  made.webContents.once("did-finish-load", () => {
    if (made.isDestroyed()) return;
    loaded = true;
    const now = owner && watched.get(owner)?.state;
    made.webContents.send("event", "mini", { state: current(now ?? first) });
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
  // Closed is closed, however it came. Put away while the person is elsewhere, it stays away until they have been back
  // in the main window.
  if (mine) mine.dismissed = mine.away;
  if (mine?.state) mine.state = { ...mine.state, pinned: false };
  w.tell("miniClosed", {});
  settle();
}

/** Passes a yes or no given in the small window to the page that has the chat, which knows whether it is still asked. */
export function miniAnswer(w: AppWindow, id: number, yes: boolean) {
  const state = watched.get(w)?.state;
  // Only the question the small window was last told about can be answered from it.
  if (!state?.ask?.quick || state.ask.id !== id) throw new Error("That question is no longer open.");
  w.tell("miniAnswer", { chat: state.chat, id, yes: yes === true });
}
