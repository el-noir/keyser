import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, say, test } from "./support/app.ts";
import type { ElectronApplication } from "@playwright/test";

test("the work is shown live, the file being changed is marked and opened, and following can be turned off", async ({ desk }) => {
  desk.file("src/cart.ts", "export const total = (price: number) => price;\n");
  desk.file("src/tax.ts", "export const TAX = 0.2;\n");
  desk.commit();
  const edit = (path: string, old: string, text: string) => ({ tool: { name: "edit", input: { path, old, new: text } } });
  desk.model.will({ wait: 1500, ...edit("src/cart.ts", "=> price;", "=> price * 1.2;") }, { wait: 800, say: "Added the tax." });
  const { page } = await desk.start();
  const chat = page.getByRole("main", { name: "Chat" });
  await say(page, "add the tax");
  const live = chat.getByRole("region", { name: "What Keyser is doing now" });
  await expect(live).toBeVisible();
  // The change is written out in the live view, and the file opens beside the chat with the change marked.
  await expect(live.locator(".code-line.plus")).toContainText("price * 1.2");
  await expect(page.locator(".monaco-diff-editor .view-lines").last()).toContainText("price * 1.2");
  await expect(page.getByRole("treeitem", { name: /cart\.ts/ })).toBeVisible();
  await expect(chat.getByText("Added the tax.")).toBeVisible();
  // When the work is over the live view goes, and the strip that shows where the time went stays.
  await expect(live).toHaveCount(0);
  await expect(chat.getByRole("img", { name: /The model took .+, the steps / })).toBeVisible();

  // With following off, a changed file is not opened.
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("switch", { name: "Follow Keyser's work" }).click();
  await page.keyboard.press("ControlOrMeta+,");
  desk.model.will(edit("src/tax.ts", "0.2", "0.25"), { say: "Raised it." });
  await say(page, "raise the tax");
  await expect(chat.getByText("Raised it.")).toBeVisible();
  await expect(page.getByRole("tab", { name: /tax\.ts/ })).toHaveCount(0);
  expect(desk.read("src/tax.ts")).toContain("0.25");
});

test("an empty chat offers things to start with, and the accent and movement can be chosen", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.model.will({ say: "It is a shop." });
  const { page } = await desk.start();
  await page.getByRole("button", { name: "Show me around this project" }).click();
  await expect(page.getByText("It is a shop.")).toBeVisible();

  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("radio", { name: "ocean" }).click();
  await page.getByRole("radiogroup", { name: "Movement" }).getByRole("radio", { name: "Off" }).click();
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-accent", "ocean");
  await expect(root).toHaveAttribute("data-motion", "off");
  // The choice is still there when the window is loaded again.
  await page.reload();
  await expect(root).toHaveAttribute("data-accent", "ocean");
  await expect(root).toHaveAttribute("data-motion", "off");
});

/**
 * The small window, whenever it came. On a screen shared with other programs Keyser's window can go behind one of them
 * at any moment, and then the small window is there before the test asks for it.
 */
async function smallWindow(app: ElectronApplication) {
  const found = () => app.windows().find((w) => !w.isClosed() && w.url().endsWith("#mini"));
  await expect.poll(() => !!found()).toBe(true);
  return found()!;
}

test("a small window shows the work above other apps, by hand or when Keyser's window goes out of sight", async ({ desk }) => {
  desk.file("src/cart.ts", "export const total = (price: number) => price;\n");
  desk.commit();
  const edit = { tool: { name: "edit", input: { path: "src/cart.ts", old: "=> price;", new: "=> price * 1.2;" } } };
  desk.model.will({ wait: 2500, ...edit }, { wait: 1500, say: "Added the tax." });
  const { app, page } = await desk.start(process.env.KEYSER_SHOTS ? { args: ["--force-device-scale-factor=2"] } : undefined);
  const chat = page.getByRole("main", { name: "Chat" });
  await say(page, "add the tax");
  await chat.getByRole("button", { name: "Small window" }).click();
  const small = await smallWindow(app);
  const view = small.getByRole("main", { name: "What Keyser is doing now" });
  await expect(view).toBeVisible();
  await expect(view).toContainText("shop");
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isAlwaysOnTop()).length)).toBe(1);
  await expect(chat.getByText("Added the tax.")).toBeVisible();
  // Done, with what came of it: how the answer opens, and how much was changed.
  await expect(view).toContainText("Done");
  await expect(view).toContainText("Added the tax.");
  await expect(view).toContainText("1 file changed+1−1");
  // No check was run, so nothing is called proved.
  await expect(view).not.toContainText("Proved");
  if (process.env.KEYSER_SHOTS) { await small.waitForTimeout(900); await small.screenshot({ path: `${process.env.KEYSER_SHOTS}/done.png` }); }
  // Its own button puts it away, and the main window knows.
  // The click ends the page it was made on, so its own end is not waited for.
  await Promise.all([small.waitForEvent("close"), small.getByRole("button", { name: "Close the small window" }).click().catch(() => {})]);
  await expect.poll(() => app.windows().length).toBe(1);

  // With the main window out of sight the small one comes by itself, shows a question, and leads back to it.
  desk.settings({ model: "lab/small", gate: "off", sandbox: "off", approvals: "ask" });
  desk.model.will({ wait: 1200, tool: { name: "bash", input: { command: "echo hi > made.txt" } } }, { say: "Made it." });
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await say(page, "make the file");
  await expect(page.getByText(/^Working, /)).toBeVisible();
  // A test screen does not say which window is in front, so the person being in the main window is said for it.
  await app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find((w) => !w.isAlwaysOnTop())!;
    main.emit("focus");
    main.hide();
  });
  const second = await smallWindow(app);
  // The whole command can be read there, so the yes can be given there too, without going back to Keyser.
  await expect(second.getByText("Run this command?")).toBeVisible();
  await expect(second.getByText("echo hi > made.txt")).toBeVisible();
  const yes = second.getByRole("button", { name: "Yes", exact: true });
  // When the yes is not offered, what both windows show says which of them fell behind.
  await expect(yes).toBeVisible().catch(async (e: Error) => {
    throw new Error(`${e.message}\nThe small window shows: ${await second.locator("body").innerText().catch(() => "nothing, it is gone")}\nThe chat shows: ${await Promise.race([page.evaluate(() => document.querySelector<HTMLElement>('main[aria-label="Chat"]')?.innerText ?? "no chat"), new Promise<string>((done) => setTimeout(() => done("nothing: its page did not answer in 5 seconds"), 5000))])}`);
  });
  await yes.click();
  await expect.poll(() => existsSync(join(desk.root, "made.txt"))).toBe(true);
  await expect(second.getByText(/^Done/)).toBeVisible();
  // The small window goes once Keyser is back in front, which can be before the click has been answered.
  await second.getByRole("button", { name: "Open Keyser" }).click().catch(() => {});
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.isAlwaysOnTop())!.isVisible())).toBe(true);
  await expect(page.getByText("Made it.")).toBeVisible();
});

test("finished work can be played again step by step, and the time strip points at its steps", async ({ desk }) => {
  desk.file("src/cart.ts", "export const total = (price: number) => price;\n");
  desk.commit();
  desk.model.will({ wait: 300, tool: { name: "read", input: { path: "src/cart.ts" } } }, { wait: 300, tool: { name: "edit", input: { path: "src/cart.ts", old: "=> price;", new: "=> price * 1.2;" } } }, { wait: 300, say: "Added the tax." });
  const { page } = await desk.start();
  const chat = page.getByRole("main", { name: "Chat" });
  await say(page, "add the tax");
  await expect(chat.getByText("Added the tax.")).toBeVisible();
  await expect(chat.getByRole("button", { name: "Stop" })).toHaveCount(0);
  // Pointing at a step's piece of the strip lights that step in the list.
  await chat.locator(".tape .strip i.k-edit").hover();
  await expect(chat.locator(".step-item.pointed")).toContainText("Edit");
  const again = chat.getByRole("region", { name: "What Keyser did, played again" });
  // The first step is on show for little more than a second, so it is looked for from before the click.
  const first = expect(again).toContainText("Reading");
  await chat.getByRole("button", { name: "Replay" }).click();
  await first;
  await expect(again.locator(".code-line.plus")).toContainText("price * 1.2");
  // It ends by itself after the last step, and nothing was run a second time.
  await expect(again).toHaveCount(0);
  await expect(chat.getByRole("button", { name: "Replay" })).toBeVisible();
  expect(desk.read("src/cart.ts")).toContain("price * 1.2;");
});

test("the small window can be shown and closed at any time from the search box", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.model.will({ say: "Hello from the small window." });
  const { app, page } = await desk.start();
  await expect(page.getByRole("tree")).toBeVisible();
  const pick = async (words: string) => {
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type(words);
    await expect(page.getByRole("dialog", { name: "Search files and actions" }).getByRole("option").first()).toContainText(words);
    await page.keyboard.press("Enter");
  };
  await pick("Show the small window");
  const small = await smallWindow(app);
  const view = small.getByRole("main", { name: "What Keyser is doing now" });
  await expect(view).toContainText("Ready");
  await expect(view).toContainText("shop");
  // With nothing running, the next piece of work can be asked for right there.
  await view.getByLabel("Ask Keyser").fill("say hello");
  await view.getByLabel("Ask Keyser").press("Enter");
  await expect(page.getByText("Hello from the small window.")).toBeVisible();
  await expect(view).toContainText("Done");
  await pick("Close the small window");
  await expect.poll(() => app.windows().filter((w) => !w.isClosed()).length).toBe(1);
});

test("the small window says how many other chats are at work", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  // Long waits, ended by hand: on a busy machine the first chat must not be done before the third has begun.
  for (const name of ["alpha", "beta", "gamma"]) desk.model.when(`make ${name}`, { wait: 60_000, say: `Made ${name}.` });
  const { app, page } = await desk.start(process.env.KEYSER_SHOTS ? { args: ["--force-device-scale-factor=2"] } : undefined);
  const chat = page.getByRole("main", { name: "Chat" });
  await say(page, "make alpha");
  for (const name of ["beta", "gamma"]) {
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    await expect(page.getByText("What are we doing in shop?")).toBeVisible();
    await say(page, `make ${name}`);
  }
  // The search box puts the other chats at work first, each with what it is doing, and goes to the one picked.
  await page.keyboard.press("ControlOrMeta+K");
  const found = page.getByRole("dialog", { name: "Search files and actions" }).getByRole("option");
  await expect(found.nth(0)).toContainText(/make alpha.*(Waiting|Thinking)/);
  await expect(found.nth(1)).toContainText(/make beta.*(Waiting|Thinking)/);
  if (process.env.KEYSER_SHOTS) { await page.waitForTimeout(600); await page.screenshot({ path: `${process.env.KEYSER_SHOTS}/at-work.png` }); }
  await found.nth(1).click();
  await expect(page.getByRole("tab", { name: /make beta/ })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: /make gamma/ }).click();
  await chat.getByRole("button", { name: "Small window" }).click();
  const small = await smallWindow(app);
  const view = small.getByRole("main", { name: "What Keyser is doing now" });
  // The chat in front is the one shown, and the other two are counted.
  await expect(view).toContainText("make gamma");
  await expect(view).toContainText("+2 more at work");
  if (process.env.KEYSER_SHOTS) { await small.waitForTimeout(900); await small.screenshot({ path: `${process.env.KEYSER_SHOTS}/others.png` }); }
  // The count is a button: it turns the small window to the next chat at work, and round again.
  const more = view.getByRole("button", { name: "+2 more at work" });
  await more.click();
  await expect(view).toContainText("make alpha");
  await more.click();
  await expect(view).toContainText("make beta");
  await more.click();
  await expect(view).toContainText("make gamma");
  // Stopped one by one, they are counted down.
  await page.getByRole("tab", { name: /make alpha/ }).click();
  await chat.getByRole("button", { name: "Stop" }).click();
  await expect(view).toContainText("+1 more at work");
  await page.getByRole("tab", { name: /make beta/ }).click();
  await chat.getByRole("button", { name: "Stop" }).click();
  await expect(view).not.toContainText("more at work");
  await page.getByRole("tab", { name: /make gamma/ }).click();
  await chat.getByRole("button", { name: "Stop" }).click();
  await expect(chat.getByRole("button", { name: "Stop" })).toHaveCount(0);
});

test("with Settings open the side strip marks only Settings, and a press there brings that thing out", async ({ desk }) => {
  desk.file("notes.txt", "hello\n");
  const { page } = await desk.start();
  const strip = page.getByRole("navigation", { name: "Open beside the chat" });
  const files = strip.getByRole("button", { name: "Files" });
  const terminal = strip.getByRole("button", { name: "Terminal" });
  const settings = page.getByRole("main", { name: "Settings" });
  await expect(files).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ControlOrMeta+,");
  await expect(settings).toBeVisible();
  await expect(files).toHaveAttribute("aria-pressed", "false");
  // Files were open behind Settings: the press shows them again, it does not close them unseen.
  await files.click();
  await expect(settings).toHaveCount(0);
  await expect(files).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("treeitem", { name: /notes\.txt/ })).toBeVisible();
  // The terminal was not open: the press leaves Settings and opens it.
  await page.keyboard.press("ControlOrMeta+,");
  await expect(settings).toBeVisible();
  await terminal.click();
  await expect(settings).toHaveCount(0);
  await expect(terminal).toHaveAttribute("aria-pressed", "true");
});
