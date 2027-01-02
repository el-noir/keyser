// The small window: it stays above other apps and shows what Keyser is doing, for when its own window is out of sight.
// The main window's page says what to show. Whether it is on screen is decided here, where the windows are known.
import { join } from "node:path";
import { BrowserWindow, nativeTheme, screen } from "electron";
import type { MiniState } from "@shared/api.ts";
import { isQuitting } from "./background.ts";
import { liveChats, onLive } from "./hub.ts";
import { HOME } from "./page.ts";
import type { AppWindow } from "./window.ts";

const WIDTH = 380;
const HEIGHT = 172;
export const MINI_TITLE = "Keyser, small window";

interface Watched {
  state?: MiniState;
  /** The main window is behind another app, as far as it has been told. */
  behind: boolean;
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

/**
 * Out of sight: not on screen at all, made small, or behind another app. The first two are asked of the window each
 * time, since they are facts. Being behind another app is only known from being told, so it is remembered.
 */
const away = (w: AppWindow, mine: Watched) => !w.window.isDestroyed() && (!w.window.isVisible() || w.window.isMinimized() || mine.behind);

let following = false;

/** Starts following a main window, so the small one can come up when it goes out of sight. */
export function watchWindow(w: AppWindow) {
  if (!following) onLive(() => settle());
  following = true;
  const mine: Watched = { behind: false, dismissed: false };
  watched.set(w, mine);
  const back = () => {
    // A window that is not on screen cannot be in front, whatever the system says about it.
    if (w.window.isDestroyed() || !w.window.isVisible()) return;
    mine.behind = false;
    mine.dismissed = false;
    settle();
  };
  w.window.on("blur", () => {
    // Clicking the small window takes the main one out of front as well, and on some systems the small one is not yet
    // in front at this moment. So it is looked at a little later, and only counts when the person is still away.
    setTimeout(() => {
      if (quiet > 0 || w.window.isDestroyed() || w.window.isFocused() || (mini && !mini.isDestroyed() && mini.isFocused())) return;
      mine.behind = true;
      settle();
    }, 150);
  });
  w.window.on("focus", back);
  w.window.on("show", back);
  w.window.on("restore", back);
  w.window.on("hide", settle);
  w.window.on("minimize", settle);
  w.window.on("closed", () => {
    watched.delete(w);
    settle();
  });
}

export function miniState(w: AppWindow, state: MiniState) {
  const mine = watched.get(w);
  if (!mine) return;
  mine.state = state;
  w.atWork = state.phase === "working" || state.phase === "asking";
  w.rest();
  settle();
}

/**
 * What to show now. Finished work is news for a while, and after that nothing is running.
 *
 * A window that is out of sight can be slow to say that its chat has a question. The engine says so on its own, and a
 * question is the one thing that must not be missed, so it is shown from there until the window catches up. Shown this
 * way it can only be answered in Keyser: what the small window may answer itself is decided by the window.
 */
function shownNow(state: MiniState, w?: AppWindow): MiniState {
  // Any chat of the window counts, the one the window last spoke of first.
  const asking = state.phase === "asking" ? [] : liveChats().filter((c) => c.ask && !c.ended && (c.chat === state.chat || w?.project?.has(c.chat)));
  const live = asking.find((c) => c.chat === state.chat) ?? asking[0];
  const open = live?.ask;
  if (live && open) return { ...state, chat: live.chat, title: live.chat === state.chat ? state.title : live.title, phase: "asking", headline: open.kind === "question" ? "Keyser has a question" : "Keyser needs your yes", subject: `${open.title} ${open.body}`.trim(), kind: "ask", lines: [], until: undefined, ask: undefined };
  return state.phase === "done" && state.until !== undefined && Date.now() >= state.until ? { ...state, phase: "idle", headline: "Ready", subject: "", kind: "think", lines: [], steps: 0, chat: state.front?.chat ?? state.chat, title: state.front?.title ?? state.title } : state;
}

const wanted = (w: AppWindow, mine: Watched) => !!mine.state && (mine.state.pinned || (mine.state.away && away(w, mine) && !mine.dismissed && shownNow(mine.state, w).phase !== "idle"));

let expiry: ReturnType<typeof setTimeout> | undefined;

function settle() {
  // The window whose work most needs a look: a question first, then work under way.
  const rank = ([w, mine]: [AppWindow, Watched]) => ({ asking: 0, working: 1, done: 2, idle: 3 })[shownNow(mine.state!, w).phase];
  const [next] = [...watched].filter(([w, mine]) => !w.window.isDestroyed() && wanted(w, mine)).sort((a, b) => rank(a) - rank(b));
  if (!next) {
    owner = undefined;
    const old = mini;
    mini = undefined;
    if (old && !old.isDestroyed()) old.destroy();
    loaded = false;
    return;
  }
  owner = next[0];
  const state = shownNow(next[1].state!, next[0]);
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
    // On a Mac the first click on a window that is not in front would otherwise only bring it forward.
    acceptFirstMouse: true,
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
  // "moved" is not told everywhere, so both are listened to.
  made.on("moved", keepPlace);
  made.on("move", keepPlace);
  // A page that did not come up, or went down, leaves nothing to show. It is tried again the next time something changes.
  const lost = () => {
    if (mini !== made) return;
    mini = undefined;
    loaded = false;
    if (!made.isDestroyed()) made.destroy();
  };
  made.webContents.on("did-fail-load", (_event, _code, _text, _url, main) => void (main && lost()));
  made.webContents.on("render-process-gone", lost);
  // Closed with the system's own keys instead of its button: that is the person putting it away too.
  made.on("close", () => {
    keepPlace();
    const w = owner;
    if (mini !== made || !w || isQuitting()) return;
    mini = undefined;
    loaded = false;
    miniClose(w);
  });
  made.webContents.once("did-finish-load", () => {
    if (made.isDestroyed()) return;
    loaded = true;
    const now = owner && watched.get(owner)?.state;
    made.webContents.send("event", "mini", { state: shownNow(now ?? first, owner) });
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
  // Closed by a click in it, the main window may be told a moment later that it is no longer in front. That must not
  // bring the small window straight back.
  const clicked = !!mini && !mini.isDestroyed() && mini.isFocused();
  // Closed is closed, however it came, and for every window it could have spoken for next. Put away while the person is
  // elsewhere, it stays away until they have been back in the main window.
  for (const [other, mine] of watched) {
    if (other !== w && !wanted(other, mine)) continue;
    mine.dismissed = clicked || away(other, mine);
    if (mine.state) mine.state = { ...mine.state, pinned: false };
    other.tell("miniClosed", {});
  }
  settle();
}

/**
 * Passes a yes or no given in the small window to the page that has the chat. The answer names the chat, the question
 * and the words that were on show. Questions are numbered within a chat, so a number alone could mean another chat's
 * question that took its place a moment before the click.
 */
export function miniAnswer(w: AppWindow, shown: { chat: string; id: number; body: string }, yes: boolean) {
  const state = watched.get(w)?.state;
  if (!state?.ask?.quick || state.chat !== shown.chat || state.ask.id !== shown.id || state.ask.body !== shown.body) throw new Error("That question is no longer open.");
  w.tell("miniAnswer", { chat: state.chat, id: state.ask.id, body: state.ask.body, yes: yes === true });
}

/**
 * Passes on words typed in the small window. Only while nothing is running and nothing is asked: words typed while a
 * question is open would answer it, and that is for the main window, where the whole question can be seen.
 */
export function miniSay(w: AppWindow, said: { chat: string; text: string }) {
  const mine = watched.get(w);
  const now = mine?.state && shownNow(mine.state, w);
  const words = said.text.trim();
  // The chat is the one the small window named under its box, so the words cannot land anywhere else.
  if (!now || (now.phase !== "idle" && now.phase !== "done") || now.chat !== said.chat || !words || words.length > 4000) throw new Error("Keyser cannot take that now.");
  w.tell("miniSay", { chat: now.chat, text: words });
}
