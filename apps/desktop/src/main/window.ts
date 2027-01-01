// One window, with one project in it.
import { homedir } from "node:os";
import { join } from "node:path";
import { BrowserWindow, dialog, nativeTheme, session, shell, type TitleBarOverlayOptions } from "electron";
import type { AccountEvent, AccountMethods } from "@protocol/messages.ts";
import type { Events } from "@shared/api.ts";
import { Engine } from "./engine.ts";
import { AGENT_PARTITION } from "./pages.ts";
import { Project } from "./project.ts";
import { HOME, isHome } from "./page.ts";
import * as store from "./store.ts";

/** Height of the bar that holds the chat tabs. The system draws its own buttons over the end of it. */
const BAR = 42;
export const BROWSER_PARTITION = "persist:browser";

const overlay = (): TitleBarOverlayOptions => (nativeTheme.shouldUseDarkColors ? { color: "#262626", symbolColor: "#b3b3b1", height: BAR } : { color: "#ececea", symbolColor: "#4e4e4c", height: BAR });

/** Only web addresses leave the app. Anything else could start a program. */
export function openOutside(url: string) {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
}

export class AppWindow {
  static all = new Set<AppWindow>();
  readonly window: BrowserWindow;
  project: Project | undefined;
  unsaved = 0;
  /** Keys, sign-ins and models before any folder is open, so a new person can connect a model first. */
  #lobby: Engine<AccountEvent> | undefined;

  constructor() {
    const { width, height, maximized } = store.load().size;
    this.window = new BrowserWindow({
      width, height, minWidth: 760, minHeight: 480, show: false,
      title: "Keyser",
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#1d1d1d" : "#ffffff",
      titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
      ...(process.platform === "darwin" ? { trafficLightPosition: { x: 14, y: 14 } } : { titleBarOverlay: overlay() }),
      webPreferences: { preload: join(import.meta.dirname, "../preload/index.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true, spellcheck: false },
    });
    AppWindow.all.add(this);
    if (maximized) this.window.maximize();
    this.#guard();
    this.window.once("ready-to-show", () => this.window.show());
    this.window.on("close", (event) => {
      if (!this.#mayClose()) return event.preventDefault();
      const normal = this.window.getNormalBounds();
      store.save({ size: { width: normal.width, height: normal.height, maximized: this.window.isMaximized() } });
    });
    this.window.on("closed", () => {
      AppWindow.all.delete(this);
      // What the page remembers about its layout is written to disk a while after it is set. Quitting does not wait for that.
      session.defaultSession.flushStorageData();
      this.project?.close();
      this.project = undefined;
      this.#lobby?.close();
    });
  }

  /** Shows the page, with a folder already open in it when one is given. */
  async load(folder?: string) {
    if (folder) await this.open(folder).catch(() => {});
    await this.window.loadURL(HOME);
  }

  static of(contents: Electron.WebContents): AppWindow | undefined {
    return [...AppWindow.all].find((w) => !w.window.isDestroyed() && w.window.webContents === contents);
  }

  tell = <K extends keyof Events>(event: K, value: Events[K]) => {
    if (!this.window.isDestroyed()) this.window.webContents.send("event", event, value);
  };

  /** The account side of the open project, or one that belongs to no project while none is open. */
  account(method: keyof AccountMethods, params: unknown): Promise<unknown> {
    if (this.project) return this.project.account(method, params);
    this.#lobby ??= new Engine<AccountEvent>(["account"], homedir(), (event) => {
      if (event.type === "failed") this.#lobby = undefined;
      else this.tell("account", { event });
    });
    return this.#lobby.call(method, params);
  }

  async open(folder: string) {
    const next = await Project.open(folder, this.tell);
    this.project?.close();
    this.#lobby?.close();
    this.#lobby = undefined;
    this.project = next;
    this.unsaved = 0;
    this.window.setTitle(`${store.describe(next.root).name} - Keyser`);
    store.remember(next.root);
    return store.describe(next.root);
  }

  themeChanged() {
    if (process.platform !== "darwin") this.window.setTitleBarOverlay(overlay());
    this.window.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#1d1d1d" : "#ffffff");
    this.tell("dark", { dark: nativeTheme.shouldUseDarkColors });
  }

  /** The window shows the app's own page and nothing else. Web pages live in the browser pane, cut off from the app. */
  #guard() {
    const page = this.window.webContents;
    page.on("will-navigate", (event) => {
      if (!isHome(event.url)) event.preventDefault();
    });
    page.setWindowOpenHandler(({ url }) => {
      openOutside(url);
      return { action: "deny" };
    });
    page.on("will-attach-webview", (event, preferences, params) => {
      delete preferences.preload;
      Object.assign(preferences, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false });
      if ((params.partition !== BROWSER_PARTITION && params.partition !== AGENT_PARTITION) || !/^(https?:\/\/|about:blank$)/i.test(params.src ?? "")) event.preventDefault();
    });
    page.on("did-attach-webview", (_, web) => {
      const allowed = (url: string) => /^(https?:\/\/|about:blank$)/i.test(url);
      web.on("will-navigate", (event) => {
        if (!allowed(event.url)) event.preventDefault();
      });
      web.on("will-redirect", (event) => {
        if (!allowed(event.url)) event.preventDefault();
      });
      web.setWindowOpenHandler(({ url }) => {
        if (!/^https?:\/\//i.test(url)) return { action: "deny" };
        // The agent has one page. A link that asks for a new window opens in it, so the agent can follow where it leads.
        if (web.session === session.fromPartition(AGENT_PARTITION)) void web.loadURL(url).catch(() => {});
        else this.tell("popup", { url });
        return { action: "deny" };
      });
    });
  }

  #mayClose(): boolean {
    const working = this.project?.working ?? 0;
    if (!working && !this.unsaved) return true;
    const what = [
      ...(this.unsaved ? [`${this.unsaved === 1 ? "One file has" : `${this.unsaved} files have`} changes that are not saved.`] : []),
      ...(working ? [`Keyser is still working in ${working === 1 ? "one chat" : `${working} chats`}. Closing stops it. The conversation is kept.`] : []),
    ];
    return dialog.showMessageBoxSync(this.window, { type: "question", message: "Close this window?", detail: what.join("\n"), buttons: ["Close", "Cancel"], defaultId: 1, cancelId: 1, noLink: true }) === 0;
  }
}
