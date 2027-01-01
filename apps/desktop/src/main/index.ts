import { resolve } from "node:path";
import { app, nativeTheme, session } from "electron";
import { watchBackground } from "./background.ts";
import { allStopped } from "./engine.ts";
import { readShellEnvironment } from "./environment.ts";
import { closeHub } from "./hub.ts";
import { answerWindows } from "./ipc.ts";
import { watchForFaults } from "./log.ts";
import { setMenu } from "./menu.ts";
import { declarePage, servePage } from "./page.ts";
import * as store from "./store.ts";
import { syncCommand } from "./update.ts";
import { AGENT_PARTITION } from "./pages.ts";
import { AppWindow, BROWSER_PARTITION } from "./window.ts";

/** A folder given on the command line: `keyser-desktop path/to/project`. */
const folderIn = (argv: string[]) => argv.slice(1).filter((a) => !a.startsWith("-"))[app.isPackaged ? 0 : 1];

const openWindow = AppWindow.start;

declarePage();
// A folder of its own for the app's data, so tests and a second copy never touch the real one.
if (process.env.KEYSER_APP_DATA) app.setPath("userData", process.env.KEYSER_APP_DATA);

watchForFaults();

// The spelling checker's word lists come from a Google server, which has no business knowing that the app is open. They
// are asked for as soon as a session is made, so this cannot wait until the app is ready.
app.on("session-created", (s) => {
  s.setSpellCheckerLanguages([]);
  s.setSpellCheckerEnabled(false);
});

// Windows shows a notification only for an app it can name, and this is the name the installer gave the shortcut.
if (process.platform === "win32") app.setAppUserModelId("dev.keyser.desktop");

/**
 * True when no other Keyser is open. On Windows one that was killed a moment ago still counts for as long as its helper
 * programs take to end, and whoever starts it again right away would see nothing happen. Asking again is harmless where
 * there is another: it only comes to the front.
 */
function alone(): boolean {
  for (let tries = process.platform === "win32" ? 6 : 1; ; tries--) {
    if (app.requestSingleInstanceLock()) return true;
    if (tries <= 1) return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
}

if (!alone()) app.quit();
else {
  app.on("second-instance", (_, argv, cwd) => {
    const folder = folderIn(argv);
    if (folder) return void openWindow(resolve(cwd, folder));
    // Starting Keyser again is also how a window that was closed while the agent works comes back.
    const [w] = [...AppWindow.all].sort((a, b) => Number(a.window.isVisible()) - Number(b.window.isVisible()));
    if (!w) return void openWindow();
    w.reveal();
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  // On some systems a program started by the app ends with it. Chats are given the moment they need to save first.
  app.on("will-quit", (event) => {
    closeHub();
    const saving = allStopped();
    if (!saving) return;
    event.preventDefault();
    void saving.then(() => app.quit());
  });
  app.on("activate", () => {
    if (!AppWindow.all.size) void openWindow();
    else if (![...AppWindow.all].some((w) => w.window.isVisible())) AppWindow.all.forEach((w) => w.reveal());
  });
  void app.whenReady().then(async () => {
    nativeTheme.themeSource = store.load().theme;
    nativeTheme.on("updated", () => AppWindow.all.forEach((w) => w.themeChanged()));
    servePage();
    answerWindows();
    watchBackground();
    setMenu();
    // Neither the app nor a page in the browser pane gets the camera, the place, notifications or the like.
    for (const s of [session.defaultSession, session.fromPartition(BROWSER_PARTITION), session.fromPartition(AGENT_PARTITION)]) {
      s.setPermissionRequestHandler((_, permission, answer) => answer(permission === "clipboard-sanitized-write" || permission === "fullscreen"));
      s.setPermissionCheckHandler((_, permission) => permission === "clipboard-sanitized-write" || permission === "fullscreen");
    }
    await readShellEnvironment();
    // Started a second time while it was starting, it may have a window by now.
    const folder = folderIn(process.argv);
    if (folder || !AppWindow.all.size) await openWindow(folder && resolve(folder));
    syncCommand();
  });
}
