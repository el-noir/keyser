// Things that go wrong under the app: a program behind it is lost or hangs, the page crashes, everything goes at once,
// a file it needs is damaged. Each time the work and the words are still there, and the person is told what happened.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { expect, pullThePlug, say, test, type Desk } from "./support/app.ts";

const WINDOWS = process.platform === "win32";
const NEEDS_PGREP = "finds the program by its command line";
/** The programs started with these words, the app's own ones only. */
const pids = (words: string, parent?: number) => {
  try {
    return execFileSync("pgrep", [...(parent ? ["-P", String(parent)] : []), "-f", words], { encoding: "utf8" }).trim().split("\n").map(Number);
  } catch {
    return [];
  }
};
const chatOf = (page: Page) => page.getByRole("main", { name: "Chat" });
const newChat = (page: Page) => page.getByRole("button", { name: "New chat", exact: true }).click();
const LONG = `The first half. ${"and more ".repeat(400)}`;
/** What the window shows, asked of the page itself: a page that crashed once cannot be driven by the test any more. */
const shown = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript("document.body.innerText + [...document.querySelectorAll('textarea')].map((t) => t.value).join()").catch(() => "") as Promise<string>);

/** One chat that is finished and one in the middle of its work. */
async function twoChats(desk: Desk) {
  desk.file("readme.md", "# shop\n");
  desk.model.when("hello there", { say: "Hello to you." }, { say: "Still here." });
  desk.model.when("write the notes", { tool: { name: "write", input: { path: "notes.txt", content: "kept\n" } } }, { say: LONG, pace: 100 });
  const started = await desk.start();
  const { page } = started;
  await say(page, "hello there");
  await expect(chatOf(page).getByText("Hello to you.")).toBeVisible();
  await newChat(page);
  await expect(page.getByText("What are we doing in shop?")).toBeVisible();
  await say(page, "write the notes");
  await expect(chatOf(page).getByText("The first half.")).toBeVisible();
  return started;
}

test("chats go on by themselves when the program that runs them all is lost", async ({ desk }) => {
  test.skip(WINDOWS, NEEDS_PGREP);
  const { app, page } = await twoChats(desk);
  const chat = chatOf(page);
  const [hub] = pids("serve hub", app.process().pid);
  process.kill(hub!, "SIGKILL");
  await expect(chat.getByText("This work was cut off", { exact: true })).toBeVisible();
  await expect(chat.getByText("The first half.")).toBeVisible();
  await expect(chat.locator(".step", { hasText: "notes.txt" })).toBeVisible();
  desk.model.when("Carry on from where", { say: "And the second half." });
  await chat.getByRole("button", { name: "Carry on" }).click();
  await expect(chat.getByText("And the second half.")).toBeVisible();
  await expect(chat.getByText("This work was cut off", { exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: "hello there" }).click();
  await say(page, "are you there");
  await expect(chat.getByText("Still here.")).toBeVisible();
});

test("a chat whose program hangs is ended by Stop, and can be used again", async ({ desk }) => {
  test.skip(WINDOWS, NEEDS_PGREP);
  desk.model.will({ say: LONG, pace: 150 });
  const { page } = await desk.start();
  const chat = chatOf(page);
  await say(page, "write the notes");
  await expect(chat.getByText("The first half.")).toBeVisible();
  for (const pid of pids(`serve chat --cwd ${desk.root}`)) process.kill(pid, "SIGSTOP");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(chat.getByText("This work was cut off", { exact: true })).toBeVisible();
  await expect(chat.getByText("The first half.")).toBeVisible();
  desk.model.will({ say: "Working again." });
  await say(page, "go on");
  await expect(chat.getByText("Working again.")).toBeVisible();
});

test("a page that crashes comes back by itself, with the work still going on", async ({ desk }) => {
  const { app, page } = await twoChats(desk);
  await page.getByRole("textbox", { name: "Message" }).fill("typed and not sent");
  await page.waitForTimeout(1200);
  const before = (await shown(app)).split("and more").length;
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer());
  await expect.poll(() => shown(app)).toContain("The first half.");
  const text = await shown(app);
  for (const words of ["hello there", "Working", "notes.txt", "typed and not sent"]) expect(text).toContain(words);
  // It was not started again: the same answer grows further.
  await expect.poll(async () => (await shown(app)).split("and more").length).toBeGreaterThan(before + 20);
  expect(await shown(app)).not.toContain("cut off");
});

test("a page that crashes again and again asks before it is loaded once more", async ({ desk }) => {
  const { app, page } = await desk.start();
  // Each crash waits until the page is quiet: one while the test runner still talks to it fails the test, not the app.
  await page.getByRole("textbox", { name: "Message" }).waitFor();
  await app.evaluate(({ BrowserWindow, dialog }) => {
    const seen: string[] = [];
    (globalThis as unknown as { asked: string[] }).asked = seen;
    dialog.showMessageBox = ((_: unknown, { message }: { message: string }) => {
      seen.push(message);
      return new Promise(() => {});
    }) as unknown as typeof dialog.showMessageBox;
    const shown = BrowserWindow.getAllWindows()[0]!.webContents;
    const crash = () => setTimeout(() => shown.forcefullyCrashRenderer(), 400);
    shown.on("did-finish-load", crash);
    crash();
  });
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)).toEqual(["Keyser's window keeps stopping"]);
});

test("when everything goes at once, the tabs, the panes and the words not sent are still there", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.model.will({ say: "First answer." }, { say: "Second answer." });
  const first = await desk.start();
  await say(first.page, "one thing");
  await expect(first.page.getByText("First answer.")).toBeVisible();
  await newChat(first.page);
  await say(first.page, "another thing");
  await expect(first.page.getByText("Second answer.")).toBeVisible();
  await newChat(first.page);
  await first.page.getByRole("treeitem", { name: "readme.md" }).click();
  await expect(first.page.getByRole("tab", { name: "readme.md" })).toBeVisible();
  await first.page.getByRole("textbox", { name: "Message" }).fill("a long message that is not finished");
  await first.page.waitForTimeout(1200);
  await pullThePlug(first.app);

  const { page } = await desk.start();
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("a long message that is not finished");
  await expect(page.getByRole("tab", { name: "readme.md" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "another thing" })).toBeVisible();
  await page.getByRole("tab", { name: "one thing" }).click();
  await expect(chatOf(page).getByText("First answer.")).toBeVisible();
});

test("what was typed a moment before the window was closed is there the next time", async ({ desk }) => {
  const first = await desk.start();
  await first.page.getByRole("textbox", { name: "Message" }).fill("just typed");
  await first.app.close();
  const { page } = await desk.start();
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("just typed");
});

test("a folder that is open already comes to the front instead of opening twice", async ({ desk }) => {
  desk.model.will({ say: "First answer." }, { say: "Second answer." });
  const { app, page } = await desk.start();
  await say(page, "one thing");
  await expect(page.getByText("First answer.")).toBeVisible();
  await page.evaluate(() => (window as unknown as { keyser: { call: (method: string) => Promise<unknown> } }).keyser.call("newWindow"));
  // The first window loses the keys to the new one, and its small window may come up for the answer just given.
  // That one is not the window meant here: it is told apart by its address.
  const isNew = (w: Page) => w !== page && !!w.url() && w.url() !== "about:blank" && !w.url().endsWith("#mini");
  await expect.poll(() => app.windows().some(isNew)).toBe(true);
  const other = app.windows().find(isNew)!;
  await other.getByRole("button", { name: /shop/ }).first().click();
  await expect(other.getByText("already open in another window")).toBeVisible();
  // Started once more on the same folder, the way a second copy of the app hands over what it was given.
  await app.evaluate(({ app: a }, folder) => void a.emit("second-instance", {}, [process.argv[0]!, ".", folder], folder), desk.root);
  await page.waitForTimeout(500);
  // Small windows that only tell of the work are not counted.
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isAlwaysOnTop()).length)).toBe(2);
  await other.close();
  await say(page, "another thing");
  await expect(page.getByText("Second answer.")).toBeVisible();
});

test("damaged files do not keep anyone out, and the chats are still there", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.model.will({ say: "First answer." }, { say: "pong" }, { say: "Second answer." });
  const first = await desk.start();
  await say(first.page, "one thing");
  await expect(first.page.getByText("First answer.")).toBeVisible();
  await first.page.waitForTimeout(800);
  await first.app.close();
  const data = desk.env.KEYSER_APP_DATA!;
  const halve = (path: string) => writeFileSync(path, readFileSync(path, "utf8").slice(0, 40));
  for (const name of readdirSync(data).filter((f) => /^(app|layouts)\.json/.test(f))) halve(join(data, name));
  writeFileSync(join(desk.home, "config.json"), '{"model": "lab/sm');

  const { page } = await desk.start();
  await expect(page.getByText("Your settings file is damaged and cannot be read.")).toBeVisible();
  await page.getByRole("button", { name: /^lab/ }).click();
  await page.getByRole("button", { name: "small" }).click();
  await page.getByRole("button", { name: /I will type my own/ }).click();
  await page.getByRole("button", { name: /one thing/ }).click();
  await expect(chatOf(page).getByText("First answer.")).toBeVisible();
  await say(page, "another thing");
  await expect(chatOf(page).getByText("Second answer.")).toBeVisible();
  expect(existsSync(join(desk.home, "config.json.damaged"))).toBe(true);
});

test("a project folder that is moved away while it is open is said to be gone, and nothing is written in its place", async ({ desk }) => {
  test.skip(WINDOWS, "a folder that programs run in cannot be renamed there");
  desk.file("readme.md", "# shop\n");
  desk.model.will({ say: "First answer." }, { tool: { name: "write", input: { path: "notes.txt", content: "kept\n" } } }, { say: "Second answer." });
  const { page } = await desk.start();
  await say(page, "one thing");
  await expect(page.getByText("First answer.")).toBeVisible();
  const away = `${desk.root}-away`;
  renameSync(desk.root, away);
  await say(page, "write the notes");
  await expect(page.getByText(/is not there any more/).first()).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("write the notes");
  expect(existsSync(desk.root)).toBe(false);
  // Put back, everything goes on.
  renameSync(away, desk.root);
  await page.getByRole("textbox", { name: "Message" }).press("Enter");
  await expect(page.getByText("Second answer.")).toBeVisible();
  expect(desk.read("notes.txt")).toBe("kept\n");
  mkdirSync(desk.root, { recursive: true });
});

test("what was typed in a file and not saved is back after the window was lost", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.file("todo.md", "one\n");
  const first = await desk.start();
  await first.page.getByRole("treeitem", { name: "readme.md" }).click();
  await first.page.locator(".monaco-editor .view-lines").click();
  await first.page.keyboard.type("Words not saved. ");
  await first.page.waitForTimeout(1200);
  await pullThePlug(first.app);

  const second = await desk.start();
  await expect(second.page.locator(".monaco-editor")).toContainText("Words not saved.");
  expect(desk.read("readme.md")).toBe("# shop\n");
  await second.page.locator(".monaco-editor .view-lines").click();
  await second.page.keyboard.press("ControlOrMeta+S");
  await expect.poll(() => desk.read("readme.md")).toContain("Words not saved.");

  // Let go of on closing, it is not brought back.
  await second.page.keyboard.type("Nor these. ");
  await second.page.waitForTimeout(1200);
  await second.app.evaluate(({ dialog }) => void (dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync));
  await second.app.close();
  const third = await desk.start();
  await expect(third.page.locator(".monaco-editor")).toContainText("Words not saved.");
  await expect(third.page.locator(".monaco-editor")).not.toContainText("Nor these.");
});
