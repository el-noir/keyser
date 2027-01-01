// Keyser with no window showing. While the agent works in a window that was closed, the window is only hidden, and
// this file is what the person still has of it: an icon by the clock that says what is going on and can stop it, a
// notification when the work is done or has a question, and a record of the work so that a computer that goes off in
// the middle is not the end of it.
import { Menu, Notification, Tray, app, dialog, nativeImage, powerSaveBlocker } from "electron";
import type { LiveChat } from "@protocol/hub.ts";
import icon from "../../build/icon.png?asset";
import * as hub from "./hub.ts";
import * as store from "./store.ts";
import { installUpdate } from "./update.ts";
import { AppWindow } from "./window.ts";

let tray: Tray | undefined;
let awake: number | undefined;
let quitting = false;
/** Set when the app is closing for a reason that should leave the record of the work in place, such as an update. */
let frozen = false;
let updateTo = "";
/** Notifications are kept until they are answered or gone, or they could be cleared away before a click reaches them. */
const shown = new Set<Notification>();

/** True once the person has agreed to quit. Windows then close for good, whatever is working in them. */
export const isQuitting = () => quitting;

/** A close that was called off also calls off the quit it was part of. */
export const stay = () => void (quitting = false);

/** Where the icon is, in the words of each system. */
export const where = () => (process.platform === "darwin" ? "in the menu bar at the top of the screen" : process.platform === "win32" ? "by the clock, with the small icons" : "in the tray, if your desktop has one");

const chats = (n: number) => (n === 1 ? "one chat" : `${n} chats`);
const windowOf = (chat: LiveChat) => [...AppWindow.all].find((w) => w.project?.has(chat.chat));
const hidden = () => [...AppWindow.all].filter((w) => !w.window.isDestroyed() && !w.window.isVisible());

/** Brings a conversation in front of the person. */
function show(chat?: LiveChat) {
  const windows = chat ? [windowOf(chat)].filter((w) => w !== undefined) : hidden().length ? hidden() : [...AppWindow.all].slice(0, 1);
  if (!windows.length && !chat) return void new AppWindow().load();
  for (const w of windows) {
    w.reveal();
    if (chat) w.tell("show", { chat: chat.chat });
  }
}

function notify(title: string, body: string, chat: LiveChat) {
  if (!Notification.isSupported()) return;
  const note = new Notification({ title, body, icon: nativeImage.createFromPath(icon) });
  shown.add(note);
  note.on("click", () => show(chat));
  for (const over of ["click", "close", "failed"] as const) note.on(over as "close", () => shown.delete(note));
  note.show();
}

function trayIcon() {
  const full = nativeImage.createFromPath(icon);
  const size = process.platform === "darwin" ? 18 : 16;
  const image = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) image.addRepresentation({ scaleFactor, width: size * scaleFactor, height: size * scaleFactor, buffer: full.resize({ width: size * scaleFactor, height: size * scaleFactor, quality: "best" }).toPNG() });
  return image;
}

/** One line on what Keyser is doing, for the icon and the top of its menu. */
export function headline(live: LiveChat[]): string {
  const busy = live.filter((c) => c.since !== null);
  const asking = busy.filter((c) => c.ask);
  if (asking.length) return asking.length === busy.length ? `Keyser has a question${busy.length > 1 ? ` in ${chats(busy.length)}` : ""}` : `Keyser is working in ${chats(busy.length)}, and has a question`;
  if (busy.length) return `Keyser is working in ${chats(busy.length)}`;
  return "Keyser has finished";
}

/** The icon is there exactly while a window is hidden: it stands for Keyser running where nobody can see it. */
function drawTray() {
  const live = hub.liveChats();
  if (!hidden().length) {
    tray?.destroy();
    tray = undefined;
    return;
  }
  try {
    tray ??= new Tray(trayIcon());
  } catch {
    // A desktop without a place for such icons. Starting Keyser again shows the window.
    return;
  }
  if (!tray.listenerCount("click")) tray.on("click", () => show());
  const busy = live.filter((c) => c.since !== null);
  tray.setToolTip(headline(live));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: headline(live), enabled: false },
    ...busy.map((c) => ({ label: `${c.ask ? "Question" : "Working"}: ${(c.title || "New chat").slice(0, 50)}`, click: () => show(c) })),
    { type: "separator" },
    { label: "Open Keyser", click: () => show() },
    { label: "Stop the work", enabled: busy.length > 0, click: () => void hub.stopWork() },
    { type: "separator" },
    { label: "Quit Keyser", click: () => app.quit() },
  ]));
}

/** The computer does not go to sleep in the middle of the work. The screen may still turn off. */
function stayAwake(on: boolean) {
  if (on && awake === undefined) awake = powerSaveBlocker.start("prevent-app-suspension");
  if (!on && awake !== undefined) {
    powerSaveBlocker.stop(awake);
    awake = undefined;
  }
}

/** Chats whose work was cut off because their program was lost, and who have been told of already. */
const cut = new Set<string>();

function changed(now: LiveChat[], before: LiveChat[], lost: boolean) {
  const busy = now.filter((c) => c.since !== null);
  stayAwake(busy.length > 0);
  for (const chat of now) {
    // Worked on again, whoever asked for it.
    if (chat.since !== null && cut.delete(chat.session)) store.save({ cutOff: store.load().cutOff.filter((c) => c.session !== chat.session) });
    if (chat.ended !== "cut" || !chat.session || cut.has(chat.session)) continue;
    cut.add(chat.session);
    // Offered again when the app is next started, in case nobody takes it up before that.
    store.save({ cutOff: [...store.load().cutOff.filter((c) => c.session !== chat.session), { root: chat.folder, session: chat.session, title: chat.title }].slice(-20) });
    const window = windowOf(chat);
    if (window && !(window.window.isVisible() && window.window.isFocused())) notify("Keyser stopped", `${chat.title || "The work"} was cut off. Everything up to then is kept.`, chat);
  }
  // Work that was taken away in the middle, as when everything is ended at once, stays on record to be offered again.
  if (!frozen && !lost) {
    const working = busy.filter((c) => c.session).map((c) => ({ root: c.folder, session: c.session, title: c.title }));
    if (JSON.stringify(working) !== JSON.stringify(store.load().working)) store.save({ working });
  }
  for (const chat of now) {
    const was = before.find((c) => c.chat === chat.chat);
    const window = windowOf(chat);
    // Someone looking at the window sees it there.
    if (!was || !window || (window.window.isVisible() && window.window.isFocused())) continue;
    if (chat.ask && !was.ask) notify(chat.ask.kind === "question" ? "Keyser has a question" : "Keyser needs your yes", `${chat.ask.title} ${chat.ask.body}`.trim(), chat);
    else if (was.since !== null && chat.since === null && chat.ended !== "aborted" && chat.ended !== "cut") notify(chat.ended === "done" ? "Keyser is done" : "Keyser stopped", chat.title || "Open Keyser to see what happened.", chat);
  }
  drawTray();
  if (updateTo && !busy.length) {
    const version = updateTo;
    updateTo = "";
    void updateNow(version).catch(() => {});
  }
}

/** Updates at once. Work that is going on stops, and is offered again when the app is back. */
export async function updateNow(version: string): Promise<string> {
  const note = await installUpdate(version, () => {
    frozen = true;
    quitting = true;
  });
  return note;
}

/** Updates as soon as no chat is working any more. */
export function updateWhenIdle(version: string): Promise<string> | string {
  if (!hub.working().length) return updateNow(version);
  updateTo = version;
  return `Keyser will update to ${version} as soon as the work is done.`;
}

/** Work that was cut off the last time, and is now offered again. Called once, as the app starts. */
function takeOver() {
  const { working, cutOff } = store.load();
  if (!working.length) return;
  store.save({ working: [], cutOff: [...cutOff.filter((c) => !working.some((w) => w.session === c.session)), ...working].slice(-20) });
}

export function watchBackground() {
  takeOver();
  hub.onLive(changed);
  app.on("browser-window-created", (_, window) => {
    window.on("show", drawTray);
    window.on("hide", drawTray);
    window.on("closed", drawTray);
  });
  app.on("before-quit", (event) => {
    if (quitting) return;
    const busy = hub.working().length;
    if (busy && dialog.showMessageBoxSync({ type: "question", message: "Quit Keyser?", detail: `Keyser is still working in ${chats(busy)}. Quitting stops it. The conversation is kept.`, buttons: ["Quit", "Cancel"], defaultId: 1, cancelId: 1, noLink: true }) !== 0) return event.preventDefault();
    quitting = true;
    // Stopped on purpose, so there is nothing to offer again.
    if (!frozen) {
      frozen = true;
      store.save({ working: [] });
    }
  });
}
