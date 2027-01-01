// What the whole window shares: the open project, the theme, what is showing at the side, and the account.
import { create } from "zustand";
import type { AccountMethods, Params, ProviderRow, Result, UpdateState } from "@protocol/messages.ts";
import type { Boot, ProjectInfo, Theme } from "@shared/api.ts";
import { errorText } from "@/lib/words.ts";
import { agentPage } from "@/features/browser/agent.ts";
import { send, useChats } from "./chats.ts";
import { useFiles } from "./files.ts";
import { usePanes } from "./panes.ts";
import { restore, watchLayout } from "./layout.ts";

export type Dock = "files" | "history" | null;

export interface Confirm {
  title: string;
  detail: string;
  /** The buttons, the safe one last. */
  buttons: { label: string; act?: () => void }[];
}

interface AppState {
  boot: Boot | null;
  project: ProjectInfo | null;
  recent: ProjectInfo[];
  dark: boolean;
  theme: Theme;
  dock: Dock;
  settings: boolean;
  finder: boolean;
  account: { version: string; model: string | undefined; providers: ProviderRow[] } | null;
  /** True once the person has asked to change the model. Shown beside the open project. */
  setup: boolean;
  /** The first start: no model is chosen yet, so the whole window walks through connecting one, a folder and a first task. */
  onboarding: boolean;
  /** Why the account side could not be asked, when it could not. */
  accountTrouble: string;
  message: string;
  confirm: Confirm | null;
  /** The sign-in page the account side last opened, so it can be offered again as a link. */
  signInUrl: string;
  /** What is known about a newer version. */
  update: UpdateState | null;
  /** True while a newer version is being downloaded. */
  updating: boolean;
}

export const useApp = create<AppState>(() => ({
  boot: null, project: null, recent: [], dark: true, theme: "system", dock: "files", settings: false, finder: false, account: null, setup: false, onboarding: false, accountTrouble: "", message: "", confirm: null, signInUrl: "", update: null, updating: false,
}));

const set = useApp.setState;
let clear: ReturnType<typeof setTimeout> | undefined;

/** Shows one line at the bottom of the window for a while. */
export function say(message: string) {
  clearTimeout(clear);
  set({ message });
  clear = setTimeout(() => set({ message: "" }), Math.max(4000, message.length * 70));
}

/** Runs something the person asked for, and tells them when it does not work. */
export async function attempt<T>(work: Promise<T>): Promise<T | undefined> {
  try {
    return await work;
  } catch (e) {
    say(errorText(e));
    return undefined;
  }
}

export const account = <K extends keyof AccountMethods>(method: K, params?: Params<AccountMethods, K>) =>
  window.keyser.call("account", { method, params }) as Promise<Result<AccountMethods, K>>;

export async function refreshAccount() {
  try {
    const state = await account("state");
    const { setup, onboarding } = useApp.getState();
    set({ account: state, accountTrouble: "", onboarding: onboarding || (!state.model && !setup) });
  } catch (e) {
    set({ accountTrouble: errorText(e) });
    // With a project open there is a window to say it in. Without one, the trouble is the whole screen.
    if (useApp.getState().project) say(errorText(e));
  }
}

/** Looks for a newer version. `fresh` is for a person who asked: it asks now and says what it found. */
export async function checkUpdate(fresh = false) {
  const update = fresh ? await attempt(account("update", { fresh })) : await account("update", {}).catch(() => undefined);
  if (!update) return;
  set({ update });
  if (fresh) say(update.newer ? `Keyser ${update.latest} is out.` : `Keyser ${update.current} is the newest version.`);
}

/** Gets the newer version, after asking: the app closes and work that is going on stops. */
export function installUpdate() {
  const { update, updating } = useApp.getState();
  if (!update?.latest || updating) return;
  const version = update.latest;
  set({ confirm: { title: `Update Keyser to ${version}?`, detail: "Keyser downloads it, checks it against the release's checksums, and restarts. Chats are saved; work that is going on stops. The keyser command in your terminal is updated with it.", buttons: [{ label: "Update", act: async () => {
    set({ updating: true });
    say(`Downloading Keyser ${version}…`);
    const note = await attempt(window.keyser.call("installUpdate", { version }));
    set({ updating: false });
    if (note) say(note);
  } }, { label: "Not now" }] } });
}

/** Setup is over: chats that could not start for want of a model try again. */
export async function finishSetup() {
  await refreshAccount();
  set({ setup: false });
  useChats.getState().retry();
}

/** The first start is over. What the person chose to begin with, if anything, is sent as the first message. */
export function finishOnboarding(task = "") {
  set({ onboarding: false, setup: false });
  // A chat opened before there was a model could not start. It starts again now, and takes the task once it is ready.
  if (Object.values(useChats.getState().chats).some((c) => c.talk.status === "failed")) useChats.getState().retry();
  const { chats, active } = useChats.getState();
  if (task && chats[active]) void send(chats[active], task);
}

function show(dark: boolean) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  set({ dark });
}

function enter(project: ProjectInfo) {
  set({ project, setup: false, settings: false, dock: "files" });
  useChats.getState().reset();
  usePanes.getState().reset();
  useFiles.getState().reset();
  restore(project.root);
  void refreshAccount().then(() => checkUpdate());
}

/** Leaving a project closes its chats and terminals, so unsaved files are asked about first. */
function leaving(go: () => void) {
  const unsaved = Object.keys(useFiles.getState().unsaved).length;
  const working = Object.values(useChats.getState().chats).some((c) => c.talk.since !== null);
  if (!unsaved && !working) return go();
  set({ confirm: { title: "Open another folder?", detail: [unsaved ? "Changes that are not saved will be lost." : "", working ? "Keyser is still working here, and will stop." : ""].filter(Boolean).join(" "), buttons: [{ label: "Open it", act: go }, { label: "Stay here" }] } });
}

const pick = async () => {
  const project = await attempt(window.keyser.call("pickFolder"));
  if (project) enter(project);
};

export const pickFolder = () => leaving(() => void pick());

export const openFolder = (root: string) => leaving(async () => {
  const project = await attempt(window.keyser.call("openFolder", { root }));
  if (project) enter(project);
});

export async function forgetFolder(root: string) {
  const recent = await attempt(window.keyser.call("forgetFolder", { root }));
  if (recent) set({ recent });
}

export async function setTheme(theme: Theme) {
  set({ theme });
  await attempt(window.keyser.call("setTheme", { theme }));
}

export const toggleDock = (dock: Exclude<Dock, null>) => set((s) => ({ dock: s.dock === dock ? null : dock }));

export async function start() {
  const boot = await window.keyser.call("boot");
  show(boot.dark);
  set({ boot, theme: boot.theme, recent: boot.recent });
  document.documentElement.dataset.platform = boot.platform;
  window.keyser.on("dark", ({ dark }) => show(dark));
  window.keyser.on("chat", ({ chat, event }) => useChats.getState().receive(chat, event));
  window.keyser.on("disk", ({ folders }) => useFiles.getState().changed(folders));
  window.keyser.on("popup", ({ url }) => void usePanes.getState().openBrowser(url));
  window.keyser.on("agentPage", ({ chat, show }) => agentPage(chat, show));
  window.keyser.on("account", ({ event }) => {
    if (event.type === "browser") {
      set({ signInUrl: event.url });
      void window.keyser.call("openLink", { url: event.url });
    }
  });
  window.addEventListener("focus", () => useFiles.getState().refresh());
  watchLayout();
  setInterval(() => void checkUpdate(), 6 * 60 * 60 * 1000);
  if (boot.project) enter(boot.project);
  else void refreshAccount().then(() => checkUpdate());
}
