// What the whole window shares: the open project, the theme, what is showing at the side, and the account.
import { create } from "zustand";
import type { AccountMethods, Params, ProviderRow, Result, UpdateState } from "@protocol/messages.ts";
import type { PhoneAction, PhoneState } from "@protocol/phone.ts";
import type { Boot, OnClose, ProjectInfo, Theme, Unfinished } from "@shared/api.ts";
import { errorText } from "@/lib/words.ts";
import { agentPage } from "@/features/browser/agent.ts";
import { send, useChats } from "./chats.ts";
import { useFiles } from "./files.ts";
import { usePanes } from "./panes.ts";
import { restore, saveLayout, watchLayout } from "./layout.ts";
import { easeInto, spread } from "./look.ts";
import { watchMini } from "./mini.ts";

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
  /** What closing the window does while Keyser is working. */
  onClose: OnClose;
  /** Work in this project that was cut off when the app last stopped without warning. */
  cutOff: Unfinished[];
  /** True while the window about using Keyser from a phone is open. */
  phone: boolean;
  /** What is known about phones, once it has been asked. */
  phones: PhoneState | null;
}

export const useApp = create<AppState>(() => ({
  boot: null, project: null, recent: [], dark: true, theme: "system", dock: "files", settings: false, finder: false, account: null, setup: false, onboarding: false, accountTrouble: "", message: "", confirm: null, signInUrl: "", update: null, updating: false, onClose: "ask", cutOff: [], phone: false, phones: null,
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
    if (state.trouble) say(state.trouble);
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
  const go = (when: "now" | "idle") => async () => {
    if (when === "now") {
      set({ updating: true });
      say(`Downloading Keyser ${version}…`);
    }
    const note = await attempt(window.keyser.call("installUpdate", { version, when }));
    set({ updating: false });
    if (note) say(note);
  };
  const how = "Keyser downloads it, checks it against the release's checksums, and restarts. The keyser command in your terminal is updated with it.";
  // In the middle of work the update can wait for it. Taken at once, the work stops and is offered again afterwards.
  if (Object.values(useChats.getState().chats).some((c) => c.talk.since !== null)) return set({ confirm: { title: `Update Keyser to ${version}?`, detail: `Keyser is still working. The update can wait until the work is done. If you update now, the work stops, and Keyser offers to carry on with it afterwards. ${how}`, buttons: [{ label: "Update when the work is done", act: go("idle") }, { label: "Update now", act: go("now") }, { label: "Not now" }] } });
  set({ confirm: { title: `Update Keyser to ${version}?`, detail: `${how} Chats are saved.`, buttons: [{ label: "Update", act: go("now") }, { label: "Not now" }] } });
}

/** Asks something about phones as a second screen, and keeps the answer. */
export async function phone(action: PhoneAction): Promise<PhoneState | undefined> {
  const phones = await attempt(window.keyser.call("phone", action));
  if (phones) set({ phones });
  return phones;
}

export async function setOnClose(onClose: OnClose) {
  set({ onClose });
  await attempt(window.keyser.call("setOnClose", { onClose }));
}

/** Opens the chats of this project whose work was cut off, so that carrying on is one press away. */
async function offerCutOff(root: string, all: Unfinished[]) {
  const mine = all.filter((c) => c.root === root);
  if (!mine.length) return;
  await useChats.getState().loadPast();
  if (useApp.getState().project?.root !== root) return;
  // Work that stopped before anything of it was saved has nothing to carry on from.
  const saved = new Set(useChats.getState().past.map((p) => p.id));
  for (const gone of mine.filter((c) => !saved.has(c.session))) void window.keyser.call("settleCutOff", { session: gone.session });
  const cutOff = mine.filter((c) => saved.has(c.session));
  set({ cutOff });
  if (!cutOff.length) return;
  // An empty chat that was only there because nothing else was has done its job.
  const empty = Object.values(useChats.getState().chats).filter((c) => !c.session && !c.draft && !c.early && !c.talk.turns.length);
  for (const c of cutOff.toReversed()) useChats.getState().open(c.session, c.title);
  for (const c of empty) useChats.getState().close(c.key);
}

/** The person carried on with cut-off work, or let it go. */
export function settleCutOff(session: string) {
  set((s) => ({ cutOff: s.cutOff.filter((c) => c.session !== session) }));
  void window.keyser.call("settleCutOff", { session });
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

/** The theme the window should have. A change that is still spreading shows whatever this is when it lands. */
let wanted: boolean | undefined;

function show(dark: boolean) {
  const root = document.documentElement;
  const first = wanted === undefined;
  const same = wanted === dark;
  wanted = dark;
  const change = () => {
    root.dataset.theme = wanted ? "dark" : "light";
    set({ dark: !!wanted });
  };
  // The first time there is nothing to change from.
  if (first || same) change();
  else spread(change);
}

async function enter(project: ProjectInfo) {
  // The project that is left: the person was asked about what is not saved there.
  saveLayout(true);
  const { saved, running } = await window.keyser.call("layout").catch(() => ({ saved: null, running: [] }));
  set({ project, setup: false, settings: false, dock: "files", cutOff: [] });
  useChats.getState().reset();
  usePanes.getState().reset();
  useFiles.getState().reset();
  restore(project.root, saved, running);
  void offerCutOff(project.root, useApp.getState().boot?.cutOff ?? []);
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
  if (project) await enter(project);
};

export const pickFolder = () => leaving(() => void pick());

export const openFolder = (root: string) => leaving(async () => {
  const project = await attempt(window.keyser.call("openFolder", { root }));
  if (project) await enter(project);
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
  set({ boot, theme: boot.theme, recent: boot.recent, onClose: boot.onClose });
  document.documentElement.dataset.platform = boot.platform;
  easeInto(boot.accelerated);
  window.keyser.on("dark", ({ dark }) => show(dark));
  window.keyser.on("sight", ({ seen }) => void document.documentElement.toggleAttribute("data-unseen", !seen));
  watchMini();
  window.keyser.on("chat", ({ chat, event }) => useChats.getState().receive(chat, event));
  window.keyser.on("show", ({ chat }) => {
    const found = Object.values(useChats.getState().chats).find((c) => c.engine === chat);
    if (!found) return;
    set({ settings: false, setup: false });
    useChats.getState().select(found.key);
  });
  window.keyser.on("disk", ({ folders }) => useFiles.getState().changed(folders));
  window.keyser.on("phone", ({ state }) => set({ phones: state }));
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
  if (boot.project) await enter(boot.project);
  else void refreshAccount().then(() => checkUpdate());
}
