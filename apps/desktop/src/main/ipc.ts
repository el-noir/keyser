// Answers what the window asks for. Every request is checked here: who sent it, and that its project is open.
import { app, dialog, ipcMain, nativeTheme, shell, type IpcMainInvokeEvent } from "electron";
import type { CommandState } from "@protocol/messages.ts";
import type { Methods } from "@shared/api.ts";
import * as files from "./files.ts";
import * as hub from "./hub.ts";
import { gitBefore, gitDiff, gitState } from "./git.ts";
import { miniAnswer, miniClose, miniFront, miniOwner, miniSay, miniState } from "./mini.ts";
import { isHome } from "./page.ts";
import { layoutOf, saveLayout } from "./layouts.ts";
import { log } from "./log.ts";
import { inside } from "./paths.ts";
import type { Project } from "./project.ts";
import * as store from "./store.ts";
import { updateNow, updateWhenIdle } from "./background.ts";
import { AppWindow, openOutside } from "./window.ts";

type Handlers = { [K in keyof Methods]: (params: Methods[K]["params"], from: AppWindow) => Promise<Methods[K]["result"]> | Methods[K]["result"] };

const project = (from: AppWindow): Project => {
  if (!from.project) throw new Error("Open a folder first.");
  return from.project;
};

const done = async (work: unknown): Promise<null> => {
  await work;
  return null;
};

const handlers: Handlers = {
  boot: (_, from) => ({
    platform: process.platform,
    version: app.getVersion(),
    theme: store.load().theme,
    dark: nativeTheme.shouldUseDarkColors,
    project: from.project ? store.describe(from.project.root) : null,
    recent: store.recent(),
    onClose: store.load().onClose,
    accelerated: String((app.getGPUFeatureStatus() as unknown as Record<string, string>).gpu_compositing ?? "").startsWith("enabled"),
    cutOff: store.load().cutOff,
  }),
  setTheme: ({ theme }) => {
    nativeTheme.themeSource = theme;
    return done(store.save({ theme }));
  },
  pickFolder: async (_, from) => {
    const picked = await dialog.showOpenDialog(from.window, { title: "Open a project folder", properties: ["openDirectory", "createDirectory"] });
    const folder = picked.filePaths[0];
    return folder ? from.open(folder) : null;
  },
  openFolder: ({ root }, from) => {
    // The page may only reopen a folder the person has picked before.
    if (!store.load().recent.includes(root)) throw new Error("Pick this folder with Open folder first.");
    return from.open(root);
  },
  newWindow: () => done(new AppWindow().load()),
  layout: async (_, from) => {
    const { root } = project(from);
    return { running: await project(from).begin(), saved: layoutOf(root) };
  },
  saveLayout: ({ root, layout }, from) => {
    // The last one of a project can arrive after another was opened in its window.
    if (from.project?.root === root) saveLayout(root, layout);
    return null;
  },
  forgetFolder: ({ root }) => {
    store.forget(root);
    return store.recent();
  },
  openLink: ({ url }) => done(openOutside(url)),
  reveal: async ({ path }, from) => done(shell.showItemInFolder(await inside(project(from).root, path))),
  unsaved: ({ count }, from) => {
    from.unsaved = Number(count) || 0;
    return null;
  },

  account: ({ method, params }, from) => from.account(method, params),
  command: async ({ do: what }, from) => {
    const state = (await from.account("command", { do: what })) as CommandState;
    if (what !== "status") store.save({ command: what === "remove" ? "off" : app.getVersion() });
    return state;
  },
  installUpdate: ({ version, when }) => (when === "idle" ? updateWhenIdle(version) : updateNow(version)),
  setOnClose: ({ onClose }) => done(store.save({ onClose: onClose === "keep" || onClose === "stop" ? onClose : "ask" })),
  settleCutOff: ({ session }) => done(store.save({ cutOff: store.load().cutOff.filter((c) => c.session !== session) })),
  phone: async (action) => {
    const state = await hub.phone(action);
    if (action.do === "on" || action.do === "off") store.save({ phone: state.on });
    return state;
  },
  mini: ({ state }, from) => done(miniState(from, state)),
  // The ones below are asked by the small window, and `from` is then the window it speaks for.
  miniFront: (_, from) => done(miniFront(from)),
  miniClose: (_, from) => done(miniClose(from)),
  miniAnswer: ({ chat, id, body, yes }, from) => done(miniAnswer(from, { chat: String(chat), id: Number(id), body: String(body) }, yes)),
  miniSay: ({ chat, text }, from) => done(miniSay(from, { chat: String(chat), text: String(text) })),
  chatOpen: ({ session }, from) => project(from).openChat(session),
  chatCall: ({ chat, method, params }, from) => project(from).callChat(chat, method, params),
  chatClose: ({ chat }, from) => done(project(from).closeChat(chat)),
  pageReady: ({ chat, contents }, from) => done(project(from).pages.ready(String(chat), Number(contents), from.window.webContents)),

  list: ({ folder }, from) => files.list(project(from).root, folder),
  allFiles: (_, from) => files.allFiles(project(from).root),
  read: ({ path }, from) => files.read(project(from).root, path),
  write: ({ path, text, stamp }, from) => files.write(project(from).root, path, text, stamp),
  create: ({ path, folder }, from) => done(files.create(project(from).root, path, folder)),
  rename: ({ from: a, to }, from) => done(files.move(project(from).root, a, to)),
  trash: async ({ path }, from) => {
    const { root } = project(from);
    const full = await inside(root, path);
    if (full === root) throw new Error("The project folder itself cannot be deleted from here.");
    return done(shell.trashItem(full));
  },
  watch: ({ folders }, from) => done(project(from).watcher.set(folders)),

  gitState: (_, from) => gitState(project(from).root),
  gitDiff: ({ path }, from) => gitDiff(project(from).root, path),
  gitBefore: ({ path }, from) => gitBefore(project(from).root, path),

  terminalOpen: ({ cols, rows }, from) => project(from).terminals.open(cols, rows),
  terminalWrite: ({ id, data }, from) => done(from.project?.terminals.write(id, data)),
  terminalSize: ({ id, cols, rows }, from) => done(from.project?.terminals.resize(id, cols, rows)),
  terminalClose: ({ id }, from) => done(from.project?.terminals.close(id)),
};

/** What the system says about a file that could not be read or written, as a person would. */
const WHY: Record<string, string> = {
  ENOSPC: "The disk is full, so nothing was saved. Free some space and try again.",
  EDQUOT: "Your space on this disk is used up, so nothing was saved. Free some space and try again.",
  EROFS: "This disk can only be read, so nothing was changed.",
  EACCES: "This computer does not let Keyser do that. The file or its folder is protected.",
  EPERM: "This computer does not let Keyser do that. The file is protected, or another program is using it.",
  EBUSY: "Another program is using that file. Close it there and try again.",
  EMFILE: "This computer has too many files open at once. Close a few programs and try again.",
  ENFILE: "This computer has too many files open at once. Close a few programs and try again.",
  EIO: "The disk did not answer as it should. If it is a removable one, see that it is still connected.",
  ENAMETOOLONG: "That name is too long.",
};

function inWords(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  const plain = typeof code === "string" ? WHY[code] : undefined;
  if (plain) log("asked for by the window", e);
  return plain ?? (e instanceof Error ? e.message : String(e));
}

export function answerWindows() {
  hub.onPhone((state) => AppWindow.all.forEach((w) => w.tell("phone", { state })));
  // Phones that were let in expect to find this computer as soon as the app runs.
  if (store.load().phone) void hub.phone({ do: "state" }).catch(() => {});
  ipcMain.handle("call", async (event: IpcMainInvokeEvent, method: string, params: unknown) => {
    try {
      // The small window may ask for these things and nothing else. Only it may give an answer this way.
      const small = miniOwner(event.sender);
      const from = small && (method === "miniFront" || method === "miniClose" || method === "miniAnswer" || method === "miniSay") ? small : AppWindow.of(event.sender);
      if ((method === "miniAnswer" || method === "miniSay") && !small) throw new Error("This page may not use the app.");
      if (!from || event.senderFrame !== event.sender.mainFrame || !isHome(event.senderFrame.url)) throw new Error("This page may not use the app.");
      if (!Object.hasOwn(handlers, method)) throw new Error(`There is no "${method}".`);
      return { result: await (handlers as unknown as Record<string, (p: unknown, from: AppWindow) => unknown>)[method]!(params, from) };
    } catch (e) {
      return { error: inWords(e) };
    }
  });
}

