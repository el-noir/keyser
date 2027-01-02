// One window, with one project in it.
import { homedir } from "node:os";
import { join } from "node:path";
import { BrowserWindow, dialog, nativeTheme, session, shell, type TitleBarOverlayOptions } from "electron";
import type { AccountEvent, AccountMethods } from "@protocol/messages.ts";
import type { Events } from "@shared/api.ts";
import { isQuitting, stay, where } from "./background.ts";
import { Engine } from "./engine.ts";
import { hush, watchWindow } from "./mini.ts";
import { AGENT_PARTITION } from "./pages.ts";
import { Project } from "./project.ts";
import { HOME, isHome } from "./page.ts";
import * as store from "./store.ts";
import { log } from "./log.ts";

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
  /** True once closing has been decided, so the window is not asked about again on its way out. */
  #sure = false;
  /** When the page in this window was last lost, so that one that is lost again and again is not loaded for ever. */
  #lost: number[] = [];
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
      webPreferences: { preload: join(import.meta.dirname, "../preload/index.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true, spellcheck: false,
      },
    });
    AppWindow.all.add(this);
    watchWindow(this);
    const sight = () => {
      if (this.window.isDestroyed()) return;
      this.rest();
      this.tell("sight", { seen: this.#seen() });
    };
    for (const event of ["show", "hide", "minimize", "restore"] as const) this.window.on(event as "show", sight);
    if (maximized) this.window.maximize();
    this.#guard();
    this.#watchPage();
    this.window.once("ready-to-show", () => this.window.show());
    this.window.on("close", (event) => {
      // Closing the window is not the end of the work in it. Quitting Keyser is, and that has been asked about by then.
      if (!this.#sure && !isQuitting() && this.project?.working) {
        event.preventDefault();
        return void this.#closeWhileWorking();
      }
      if (!this.#sure && !this.#mayClose()) {
        stay();
        return event.preventDefault();
      }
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
    if (this.window.isDestroyed()) return;
    const before = this.#lost.at(-1);
    await this.window.loadURL(HOME).catch(async (e: { code?: string }) => {
      // A page that crashed while it was loading is seen to below, which hears of it a moment later than this does. One
      // that is being loaded again already is fine.
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (this.window.isDestroyed() || this.#lost.at(-1) !== before || e.code === "ERR_ABORTED") return;
      log("the page could not be loaded", e);
      this.window.show();
      void dialog.showMessageBox(this.window, { type: "error", message: "Keyser could not show its window", detail: "Some of its files may be missing. Start Keyser again, and if that does not help, install it again. Your chats and settings are kept." });
    });
  }

  /** The window that has this folder open. */
  static with = (root: string) => [...AppWindow.all].find((w) => !w.window.isDestroyed() && w.project?.root === root);

  /** Opens a folder in a new window, or brings the window in front that has it open already. */
  static async start(folder?: string) {
    const root = folder && (await Project.root(folder).catch(() => undefined));
    const there = root && AppWindow.with(root);
    if (there) return there.reveal();
    await new AppWindow().load(root || undefined);
  }

  /**
   * The page is a program of its own and can crash or hang like any other. Nothing of the work is in it, so it is
   * loaded again and told what is going on. Only what was typed in the last moment can be missing.
   */
  #watchPage() {
    const page = this.window.webContents;
    page.on("render-process-gone", (_, { reason, exitCode }) => {
      if (reason === "clean-exit" || this.window.isDestroyed() || isQuitting()) return;
      log(`the page was lost (${reason}, ${exitCode})`);
      this.#waiting?.abort();
      this.unsaved = 0;
      this.#lost = [...this.#lost.filter((at) => Date.now() - at < 60_000), Date.now()];
      if (this.#lost.length <= 3) return void this.load();
      void dialog.showMessageBox(this.window, {
        type: "warning", message: "Keyser's window keeps stopping", detail: "Chats and files are kept, and work that is going on is not touched by this. Close other large programs if this computer is short of memory, then try again.",
        buttons: ["Try again", "Close the window"], defaultId: 0, cancelId: 0, noLink: true,
      }).then(({ response }) => {
        if (this.window.isDestroyed()) return;
        this.#lost = [];
        if (response === 0) return this.load();
        this.window.close();
      });
    });
    page.on("unresponsive", () => void this.#notAnswering());
    page.on("responsive", () => this.#waiting?.abort());
  }

  /** The question that is open about a page that does not answer. It goes away by itself when the page does answer. */
  #waiting: AbortController | undefined;
  async #notAnswering() {
    if (this.#waiting || this.window.isDestroyed() || !this.window.isVisible()) return;
    const asking = (this.#waiting = new AbortController());
    log("the page does not answer");
    const { response } = await dialog.showMessageBox(this.window, {
      type: "question", message: "Keyser's window is not answering", detail: "Work that is going on is not touched by this. You can wait, or load the window again. Chats, open tabs and what you typed are kept.",
      buttons: ["Wait", "Load it again"], defaultId: 0, cancelId: 0, noLink: true, signal: asking.signal,
    });
    this.#waiting = undefined;
    // Ending the page is what loads it again, above.
    if (response === 1 && !asking.signal.aborted && !this.window.isDestroyed()) this.window.webContents.forcefullyCrashRenderer();
  }

  static of(contents: Electron.WebContents): AppWindow | undefined {
    return [...AppWindow.all].find((w) => !w.window.isDestroyed() && w.window.webContents === contents);
  }

  /** Whether a chat in this window is at work or waits for an answer, as its page last said. */
  atWork = false;
  #seen = () => this.window.isVisible() && !this.window.isMinimized();

  /**
   * Lets the page rest or keeps it awake. A page that is out of sight is put to rest by the system, and now and then
   * it did not wake for what the agent sent it: a question asked while the window was hidden stayed unseen by the page
   * until the window was shown. So the page is kept awake while a chat is at work and while the window is out of
   * sight, where it is told to hold its movement still so that it draws nothing. Otherwise it is left to the system,
   * which rests a window that is covered by another.
   */
  rest() {
    if (!this.window.isDestroyed()) this.window.webContents.setBackgroundThrottling(this.#seen() && !this.atWork);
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
    const other = AppWindow.with(await Project.root(folder));
    if (other && other !== this) {
      other.reveal();
      throw new Error("This folder is already open in another window, which is now in front.");
    }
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
      // A page that crashes leaves an empty pane. It is loaded again, unless it has only just been.
      let lost = 0;
      web.on("render-process-gone", (_, { reason }) => {
        const again = reason !== "clean-exit" && Date.now() - lost > 30_000;
        lost = Date.now();
        if (again) setTimeout(() => !web.isDestroyed() && web.reload(), 100);
      });
    });
  }

  /** Shows the window again after it was hidden, or brings it to the front. */
  reveal() {
    if (this.window.isDestroyed()) return;
    if (this.window.isMinimized()) this.window.restore();
    this.window.show();
    this.window.focus();
  }

  #mayClose(): boolean {
    if (!this.unsaved) return true;
    // A hidden window cannot be asked about.
    if (!this.window.isVisible()) this.window.show();
    return dialog.showMessageBoxSync(this.window, { type: "question", message: "Close this window?", detail: `${this.unsaved === 1 ? "One file has" : `${this.unsaved} files have`} changes that are not saved.`, buttons: ["Close", "Cancel"], defaultId: 1, cancelId: 1, noLink: true }) === 0;
  }

  /**
   * The person closed the window while the agent is working in it. The work can go on without the window: it is hidden
   * with everything in it, so opening Keyser again shows the chat, the files and the terminals as they were left.
   */
  async #closeWhileWorking() {
    let choice = store.load().onClose;
    if (choice === "ask") {
      const working = this.project?.working ?? 0;
      hush(true);
      const asked = await dialog.showMessageBox(this.window, {
        type: "question", message: "Keep Keyser working?",
        detail: `Keyser is still working in ${working === 1 ? "one chat" : `${working} chats`}. It can carry on with the window closed, and tells you when it is done or has a question. Until then you find Keyser ${where()}.`,
        buttons: ["Keep working", "Stop the work and close", "Cancel"], defaultId: 0, cancelId: 2, noLink: true, checkboxLabel: "Do this every time",
      });
      hush(false);
      if (asked.response === 2) return;
      choice = asked.response === 0 ? "keep" : "stop";
      if (asked.checkboxChecked) store.save({ onClose: choice });
    }
    if (this.window.isDestroyed()) return;
    if (choice === "keep" && this.project?.working) return this.window.hide();
    if (!this.#mayClose()) return;
    this.#sure = true;
    this.window.close();
  }
}
