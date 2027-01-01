// Keyser with its window closed: the work goes on, the person is told, and everything is there on return.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { ElectronApplication } from "@playwright/test";
import { expect, say, test, type Desk } from "./support/app.ts";

const SHOTS = process.env.KEYSER_SHOTS;
const shot = async (page: import("@playwright/test").Page, name: string) => {
  if (!SHOTS) return;
  // Menus and questions fade in.
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(SHOTS, name) });
};

/** Starts the app. For pictures it is dark, sharp and a size that reads well. */
async function open(desk: Desk) {
  if (!SHOTS) return desk.start();
  mkdirSync(desk.env.KEYSER_APP_DATA!, { recursive: true });
  if (!existsSync(join(desk.env.KEYSER_APP_DATA!, "app.json"))) writeFileSync(join(desk.env.KEYSER_APP_DATA!, "app.json"), JSON.stringify({ theme: "dark" }));
  const started = await desk.start({ args: ["--force-device-scale-factor=2"] });
  await started.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isAlwaysOnTop())[0]!.setSize(1560, 930));
  return started;
}

/** Stands in for the parts of the system a test cannot see: the question on closing, notifications and the icon by the clock. */
async function system(app: ElectronApplication, onClose: number) {
  await app.evaluate(({ dialog, Notification, Tray, Menu }, answer) => {
    const seen = ((globalThis as Record<string, unknown>).seen = { asked: [] as string[], notes: [] as { title: string; body: string; click: () => void }[], tip: "", menu: [] as string[], tray: 0 });
    dialog.showMessageBox = ((_: unknown, options: Electron.MessageBoxOptions) => {
      seen.asked.push(`${options.message} ${options.detail} [${options.buttons?.join("|")}]`);
      return Promise.resolve({ response: answer, checkboxChecked: false });
    }) as typeof dialog.showMessageBox;
    Notification.isSupported = () => true;
    Notification.prototype.show = function (this: Electron.Notification) {
      seen.notes.push({ title: this.title, body: this.body, click: () => this.emit("click") });
    };
    const tip = Tray.prototype.setToolTip;
    Tray.prototype.setToolTip = function (this: Electron.Tray, text: string) {
      seen.tip = text;
      seen.tray++;
      return tip.call(this, text);
    };
    const build = Menu.buildFromTemplate.bind(Menu);
    Menu.buildFromTemplate = (template) => {
      if (template.some((t) => t.label === "Quit Keyser")) seen.menu = template.map((t) => `${t.label ?? "-"}${t.enabled === false ? " (off)" : ""}`);
      return build(template);
    };
  }, onClose);
  type Seen = { asked: string[]; notes: { title: string; body: string }[]; tip: string; menu: string[]; tray: number };
  return {
    seen: () => app.evaluate(() => JSON.parse(JSON.stringify((globalThis as unknown as { seen: Seen }).seen)) as Seen),
    closeWindow: () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isAlwaysOnTop())[0]!.close()),
    visible: () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isAlwaysOnTop()).map((w) => w.isVisible())),
    clickNote: (n: number) => app.evaluate((_, at) => (globalThis as unknown as { seen: { notes: { click: () => void }[] } }).seen.notes[at]!.click(), n),
    /** What starting Keyser a second time does. */
    startAgain: () => app.evaluate(({ app: a }) => void a.emit("second-instance", {}, [process.argv[0]!], process.cwd())),
  };
}

const sessions = (desk: Desk) => {
  const dir = join(desk.home, "sessions");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((d) => readdirSync(join(dir, d)).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(dir, d, f), "utf8")) as { id: string; title: string }));
};

test("the agent carries on with the window closed, says when it is done, and everything is there afterwards", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.model.will({ tool: { name: "write", input: { path: "notes.txt", content: "kept\n" } }, wait: 1500 }, { say: "All written down for you.", wait: 1500 });
  const { app, page } = await open(desk);
  const sys = await system(app, 0);
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const terminal = page.locator(".xterm-rows");
  await expect(terminal).toContainText(/[>$#%]\s*$/);
  await page.keyboard.type("echo still-here-42");
  await page.keyboard.press("Enter");
  await expect(terminal).toContainText(/still-here-42[\s\S]*still-here-42/);
  await say(page, "write the notes");
  await expect(page.getByText(/^Working, /)).toBeVisible();
  await sys.closeWindow();
  await expect.poll(sys.visible).toEqual([false]);
  const closing = await sys.seen();
  expect(closing.asked[0]).toContain("Keep Keyser working? Keyser is still working in one chat. It can carry on with the window closed");
  expect(closing.asked[0]).toContain("[Keep working|Stop the work and close|Cancel]");
  await expect.poll(async () => (await sys.seen()).tip).toBe("Keyser is working in one chat");
  expect((await sys.seen()).menu).toEqual(["Keyser is working in one chat (off)", "Working: write the notes", "-", "Open Keyser", "Stop the work", "-", "Quit Keyser"]);

  // Nobody is looking, and the work is finished all the same.
  await expect.poll(async () => (await sys.seen()).notes, { timeout: 30_000 }).toEqual([{ title: "Keyser is done", body: "write the notes" }]);
  expect(desk.read("notes.txt")).toBe("kept\n");
  expect(await sys.visible()).toEqual([false]);
  expect((await sys.seen()).tip).toBe("Keyser has finished");

  await sys.clickNote(0);
  await expect.poll(sys.visible).toEqual([true]);
  const chat = page.getByRole("main", { name: "Chat" });
  await expect(chat.getByText("All written down for you.")).toBeVisible();
  await expect(chat.locator(".step", { hasText: "notes.txt" })).toBeVisible();
  // The terminal that was open is the same one, not a new one.
  await expect(terminal).toContainText(/still-here-42[\s\S]*still-here-42/);
  // With nothing going on, closing the window closes Keyser as it always did.
  await sys.closeWindow();
  await expect.poll(() => app.windows().length).toBe(0);
});

test("a question asked while the window is closed waits, and a click on its notification leads to it", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.settings({ model: "lab/small", gate: "off", sandbox: "off", approvals: "ask" });
  // The question must come after the window is closed, however slow the machine: one asked while the person looks at
  // the window is not announced.
  desk.model.when("first job", { tool: { name: "bash", input: { command: "echo hi > made.txt" } }, wait: 6000 }, { say: "Made it." });
  desk.model.when("second job", { say: "Nothing to do here." });
  const { app, page } = await open(desk);
  const sys = await system(app, 0);
  await say(page, "first job");
  await expect(page.getByText(/^Working, /)).toBeVisible();
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await say(page, "second job");
  await expect(page.getByText("Nothing to do here.")).toBeVisible();
  await sys.closeWindow();
  await expect.poll(sys.visible).toEqual([false]);

  // The window counts as looked at only while it is in front, so the other chat's end may have been announced too.
  const asked = async () => (await sys.seen()).notes.findIndex((n) => n.title === "Keyser needs your yes" && n.body === "Run this command? echo hi > made.txt");
  await expect.poll(asked, { timeout: 30_000 }).toBeGreaterThan(-1);
  expect((await sys.seen()).tip).toBe("Keyser has a question");
  expect(existsSync(join(desk.root, "made.txt"))).toBe(false);
  // Starting Keyser again brings the window back as well. The notification also goes to the chat that asked.
  await sys.startAgain();
  await expect.poll(sys.visible).toEqual([true]);
  await expect(page.getByText("Nothing to do here.")).toBeVisible();
  await sys.clickNote(await asked());
  const ask = page.getByRole("group", { name: "Run this command?" });
  await shot(page, "question-after-return.png");
  await ask.getByRole("button", { name: /Run it/ }).click();
  await expect(page.getByText("Made it.")).toBeVisible();
  expect(desk.read("made.txt").trim()).toBe("hi");
});

test("the work can be stopped instead, from the question on closing or from the icon", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.model.will({ tool: { name: "write", input: { path: "notes.txt", content: "kept\n" } } }, { say: "Never said.", wait: 60_000 });
  const first = await open(desk);
  const hide = await system(first.app, 0);
  await say(first.page, "write the notes");
  await expect(first.page.locator(".step", { hasText: "notes.txt" })).toBeVisible();
  await hide.closeWindow();
  await expect.poll(hide.visible).toEqual([false]);
  await hide.startAgain();
  await expect.poll(hide.visible).toEqual([true]);
  await expect(first.page.getByText(/^Working, /)).toBeVisible();
  // The other answer to the question: stop, and close for good.
  await first.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (() => Promise.resolve({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
  await hide.closeWindow();
  await expect.poll(() => first.app.windows().length).toBe(0);
  await expect.poll(() => sessions(desk).map((s) => s.title)).toEqual(["write the notes"]);
  // On a Mac the app stays open with no window.
  await first.app.close().catch(() => {});

  const { page } = await open(desk);
  const chat = page.getByRole("main", { name: "Chat" });
  await expect(chat.locator(".step", { hasText: "notes.txt" })).toBeVisible();
  // Stopped on purpose, so nothing is offered again.
  await expect(chat.getByText("This work was cut off")).toHaveCount(0);
});

test("work cut off by a computer that goes off is offered again", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.model.will({ tool: { name: "write", input: { path: "notes.txt", content: "kept\n" } } }, { say: "Never said.", wait: 60_000 });
  const first = await open(desk);
  await say(first.page, "write the notes");
  await expect(first.page.locator(".step", { hasText: "notes.txt" })).toBeVisible();
  await expect.poll(() => sessions(desk).length).toBe(1);
  await expect.poll(() => (existsSync(join(desk.env.KEYSER_APP_DATA!, "app.json")) ? readFileSync(join(desk.env.KEYSER_APP_DATA!, "app.json"), "utf8") : "")).toContain('"title": "write the notes"');
  // Everything goes at once, as it does when the power is cut: on Windows that means the app's helper programs too,
  // which otherwise live a moment longer and make the next start think Keyser is still open.
  const gone = new Promise((resolve) => first.app.process().once("exit", resolve));
  // taskkill reports a failure when one of the helpers has ended by the time it gets to it. The app itself going is what counts,
  // and that is waited for below.
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/pid", String(first.app.process().pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      first.app.process().kill();
    }
  } else first.app.process().kill("SIGKILL");
  await gone;

  desk.model.will({ say: "Picked up where I was and finished." });
  // The system may need a moment to let go of what the ended app held.
  let started: Awaited<ReturnType<typeof open>> | undefined;
  for (let tries = 0; !started; tries++) {
    started = await open(desk).catch(async (e: Error) => {
      if (tries >= 4) throw e;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return undefined;
    });
  }
  const { page } = started;
  const chat = page.getByRole("main", { name: "Chat" });
  await expect(chat.getByText("This work was cut off")).toBeVisible();
  // One chat. Files that were open beside it may be there again too.
  await expect(page.getByRole("tablist", { name: "Chats" }).getByRole("tab")).toHaveCount(1);
  await expect(chat.locator(".step", { hasText: "notes.txt" })).toBeVisible();
  await shot(page, "cut-off.png");
  await chat.getByRole("button", { name: "Carry on" }).click();
  await expect(chat.getByText("Picked up where I was and finished.")).toBeVisible();
  await expect(chat.getByText("This work was cut off")).toHaveCount(0);
});

test("closing can be set to keep working without asking, and an update waits for the work", async ({ desk }) => {
  const release = createServer((_, res) => res.setHeader("content-type", "application/json").end(JSON.stringify({ tag_name: "v99.0.0" })));
  await new Promise<void>((ready) => release.listen(0, "127.0.0.1", ready));
  Object.assign(desk.env, { CI: "", KEYSER_UPDATE_URL: `http://127.0.0.1:${(release.address() as AddressInfo).port}/latest` });
  desk.file("readme.md", "# shop\n");
  desk.model.will({ say: "Done at last.", wait: 4000 });
  const { app, page } = await open(desk);
  const sys = await system(app, 2);
  await page.getByRole("button", { name: "Settings" }).click();
  const row = page.getByRole("button", { name: /^Closing the window while Keyser is working/ });
  await row.scrollIntoViewIfNeeded();
  await expect(row).toHaveText("Ask me");
  await shot(page, "setting.png");
  await row.click();
  await shot(page, "setting-choices.png");
  await page.getByRole("menuitem", { name: /Keep working/ }).click();
  await expect(row).toHaveText("Keep working");
  await page.keyboard.press("Escape");

  await say(page, "take your time");
  await expect(page.getByText(/^Working, /)).toBeVisible();
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await shot(page, "update-while-working.png");
  await expect(page.getByRole("button", { name: "Update now" })).toBeVisible();
  // Only a copy run from its source is taken further: an installed one would really replace itself.
  const packaged = Boolean(process.env.KEYSER_APP_PROGRAM);
  let opened: Promise<string> | undefined;
  if (packaged) await page.getByRole("button", { name: "Not now" }).click();
  else {
    await page.getByRole("button", { name: "Update when the work is done" }).click();
    await expect(page.getByText("Keyser will update to 99.0.0 as soon as the work is done.")).toBeVisible();
    opened = app.evaluate(({ shell }) => new Promise<string>((resolve) => {
      shell.openExternal = (url) => {
        resolve(url);
        return Promise.resolve();
      };
    }));
  }
  await sys.closeWindow();
  await expect.poll(sys.visible).toEqual([false]);
  expect((await sys.seen()).asked).toEqual([]);
  // A copy run from its source cannot replace itself, so it opens the release's page: the update did start by itself.
  if (opened) expect(await opened).toContain("v99.0.0");
  release.close();
});
