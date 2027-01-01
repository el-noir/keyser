// Starts the real app on a project of its own, with its own home folder, so nothing of the machine's setup is touched.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron, test as base, expect, type ElectronApplication, type Page } from "@playwright/test";
import { standIn } from "./model.ts";

const APP = fileURLToPath(new URL("../../..", import.meta.url));
/** Set to a packaged app's program to run the same tests against what people install. */
const PACKAGED = process.env.KEYSER_APP_PROGRAM;

export interface Desk {
  root: string;
  model: Awaited<ReturnType<typeof standIn>>;
  file: (path: string, text: string) => void;
  /** Without the zero bytes that Windows PowerShell puts between letters. */
  read: (path: string) => string;
  /** Saves everything so far as a commit. */
  commit: () => void;
  settings: (values: Record<string, unknown>) => void;
  providers: (values: Record<string, unknown>) => void;
  /** What the app is started with. A test adds to it before `start`. */
  env: Record<string, string>;
  /** The home folder the app and the keyser program see. */
  home: string;
  /** Opens the app on the project, or with nothing open. */
  start: (options?: { empty?: boolean; args?: string[]; /** A folder that gets a video of the window. */ record?: string }) => Promise<{ app: ElectronApplication; page: Page }>;
}

export const test = base.extend<{ desk: Desk }>({
  desk: async ({}, use) => {
    const top = realpathSync(mkdtempSync(join(tmpdir(), "keyser-app-")));
    const [root, home] = [join(top, "shop"), join(top, "home")];
    mkdirSync(root);
    mkdirSync(home);
    const model = await standIn();
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/_API_KEY$|^KEYSER_/.test(k)) env[k] = v;
    Object.assign(env, { HOME: home, USERPROFILE: home, KEYSER_HOME: home, KEYSER_APP_DATA: join(top, "app"), GIT_CONFIG_GLOBAL: join(home, "gitconfig") });
    const settings = (values: Record<string, unknown>) => writeFileSync(join(home, "config.json"), JSON.stringify(values));
    const providers = (values: Record<string, unknown>) => writeFileSync(join(home, "providers.json"), JSON.stringify(values));
    providers({ lab: { wire: "openai", baseUrl: model.url } });
    settings({ model: "lab/small", gate: "off", sandbox: "off" });
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, env, stdio: "ignore" });
    const apps: ElectronApplication[] = [];
    await use({
      root, model, settings, providers, env, home,
      file: (path, text) => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      },
      read: (path) => readFileSync(join(root, path), "utf8").replaceAll("\0", ""),
      commit: () => {
        git("init", "-q", "-b", "main");
        git("add", "-A");
        git("commit", "-q", "-m", "start");
      },
      start: async ({ empty, args = [], record } = {}) => {
        // An installed app starts as a person would start it. The bare Electron on a build machine has no sandbox set up.
        const app = await _electron.launch({ args: [...args, ...(process.getuid?.() === 0 || (process.env.CI && !PACKAGED) ? ["--no-sandbox"] : []), ...(PACKAGED ? [] : [APP]), ...(empty ? [] : [root])], cwd: APP, env, ...(PACKAGED ? { executablePath: PACKAGED } : {}), ...(record ? { recordVideo: { dir: record, size: { width: 1560, height: 930 } } } : {}) });
        apps.push(app);
        const page = await app.firstWindow();
        // An answer can be on the screen a moment before its turn is over. A person who closes the window in that
        // moment is asked first, so a test that closes it waits for the turn to end, as long as one is ending.
        const close = app.close.bind(app);
        app.close = async () => {
          await page.getByRole("button", { name: "Stop" }).waitFor({ state: "hidden", timeout: 10_000 }).catch(() => {});
          return close();
        };
        page.on("pageerror", (e) => console.log("page error:", e.message));
        page.on("console", (m) => m.type() === "error" && console.log("console:", m.text()));
        return { app, page };
      },
    });
    for (const app of apps) {
      // A test that failed while the agent was working would otherwise wait here, on the question about closing.
      await app.evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync;
      }).catch(() => {});
      await app.close().catch(() => {});
    }
    model.stop();
    rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  },
});

export { expect };

/**
 * Ends the app and everything it started at once, as a power cut does. On Windows the program a test starts is the
 * command prompt that starts Keyser, so ending only that one would leave Keyser open.
 */
export async function pullThePlug(app: ElectronApplication) {
  const child = app.process();
  const gone = new Promise((resolve) => child.once("exit", resolve));
  if (process.platform === "win32") {
    // It reports a failure when one of the programs has ended by the time it gets there. The app going is what counts.
    try {
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      child.kill();
    }
  } else child.kill("SIGKILL");
  await gone;
}

export async function say(page: Page, text: string) {
  // By its role: a chat's tab is named after its first message, which may hold the word "message" too.
  const box = page.getByRole("textbox", { name: "Message" });
  await box.fill(text);
  await box.press("Enter");
}
