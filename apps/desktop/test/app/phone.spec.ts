// Keyser from a phone: the code in the app, the yes that lets a phone in, and a real phone-sized browser that watches
// the agent, answers its question and is sent away again.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, devices, type Page } from "@playwright/test";
import type { PhoneState } from "../../../../packages/protocol/src/phone.ts";
import { expect, say, test, type Desk } from "./support/app.ts";

const SHOTS = process.env.KEYSER_SHOTS;
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(SHOTS, name) });
};

async function open(desk: Desk) {
  if (!SHOTS) return desk.start();
  mkdirSync(desk.env.KEYSER_APP_DATA!, { recursive: true });
  if (!existsSync(join(desk.env.KEYSER_APP_DATA!, "app.json"))) writeFileSync(join(desk.env.KEYSER_APP_DATA!, "app.json"), JSON.stringify({ theme: "dark" }));
  const started = await desk.start({ args: ["--force-device-scale-factor=2"] });
  await started.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1360, 860));
  return started;
}

const phones = (page: Page) => page.evaluate(() => (window as unknown as { keyser: { call: (m: string, p: unknown) => Promise<unknown> } }).keyser.call("phone", { do: "state" })) as Promise<PhoneState>;

test("a phone scans the code, is let in with a yes, answers the agent and is removed", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.settings({ model: "lab/small", gate: "off", sandbox: "off", approvals: "ask" });
  desk.model.when("first job", { tool: { name: "bash", input: { command: "echo hi > made.txt" } } }, { say: "Made it." });
  desk.model.when("from the phone", { say: "Heard you from the phone." });
  const { page } = await open(desk);
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();

  // Off until the person turns it on.
  await page.getByRole("button", { name: "Phone", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Use Keyser from your phone" });
  await expect(dialog.getByText("Nothing leaves your own network.")).toBeVisible();
  await shot(page, "1-off.png");
  await dialog.getByRole("button", { name: "Turn on" }).click();
  await expect(dialog.getByRole("img", { name: "The code to scan with your phone" })).toBeVisible();
  await expect(dialog.getByText(/This code works once, for [45]:\d\d more/)).toBeVisible();
  await expect(dialog.getByText("No phone has been let in yet.")).toBeVisible();
  await shot(page, "2-code.png");
  const state = await phones(page);
  expect(state.invite!.link).toMatch(/^http:\/\/[\d.]+:\d+\/#[\w-]{43}$/);

  // The phone: a browser of a phone's size, which opens what the code says.
  // The browser Playwright brings, or where there is none, the Chrome or Edge that is installed.
  const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" })).catch(() => chromium.launch({ channel: "msedge" }));
  const phone = await (await browser.newContext({ ...devices["Pixel 7"], colorScheme: "dark" })).newPage();
  phone.on("pageerror", (e) => console.log("phone page error:", e.message));
  // What went over the phone's link, for when it does not come back: sizes and times only.
  const wire: string[] = [];
  const began = Date.now();
  phone.on("websocket", (ws) => {
    const note = (what: string) => void wire.push(`${Date.now() - began} ${what}`);
    note("opened");
    ws.on("framesent", (f) => note(`sent ${f.payload.length}`));
    ws.on("framereceived", (f) => note(`got ${f.payload.length}`));
    ws.on("socketerror", (e) => note(`error ${e}`));
    ws.on("close", () => note("closed"));
  });
  const link = new URL(state.invite!.link);
  link.hostname = "127.0.0.1";
  await phone.goto(link.href);
  await expect(phone.getByRole("heading", { name: "Say yes on your computer" })).toBeVisible();
  // The code is gone from the address as soon as it has been read.
  expect(phone.url()).not.toContain("#");
  const number = (await phone.locator(".number").innerText()).replace(/\s/g, "");
  expect(number).toMatch(/^\d{4}$/);
  await expect(dialog.getByText("Chrome on Android wants to connect")).toBeVisible();
  expect((await dialog.locator(".number").innerText()).replace(/\s/g, "")).toBe(number);
  await shot(page, "3-asking.png");
  await dialog.getByRole("button", { name: "Allow" }).click();
  await expect(dialog.getByText("Connected now")).toBeVisible();
  // A new code is ready for the next phone, and it is not the one that was used.
  await expect.poll(async () => (await phones(page)).invite?.link).toBeTruthy();
  expect((await phones(page)).invite!.link).not.toBe(state.invite!.link);
  await shot(page, "4-connected.png");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect((await phones(page)).invite).toBeUndefined();

  // The phone sees the chat that is open on the computer, and the question the agent asks in it.
  await expect(phone.getByText("No chat is open on your computer")).toBeHidden();
  await say(page, "first job");
  await expect(phone.getByRole("heading", { name: "Needs you" })).toBeVisible();
  await phone.getByRole("button", { name: /first job/ }).click();
  await expect(phone.getByRole("group", { name: "Run this command?" })).toContainText("echo hi > made.txt");
  await phone.getByRole("button", { name: "Run it" }).click();
  await expect(phone.getByText("Made it.")).toBeVisible();
  await expect(page.getByRole("main", { name: "Chat" }).getByText("Made it.")).toBeVisible();
  expect(desk.read("made.txt").trim()).toBe("hi");

  // What is typed on the phone is said in the same chat.
  await phone.getByRole("textbox", { name: "Message" }).fill("from the phone");
  await phone.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("main", { name: "Chat" }).getByText("Heard you from the phone.")).toBeVisible();
  await expect(phone.getByText("Heard you from the phone.")).toBeVisible();

  // Opened again without a code, the phone comes back with the key it was given.
  await phone.goto(`http://127.0.0.1:${state.port}/`);
  // When the phone does not come back, what it shows instead says how far it got.
  await expect(phone.getByRole("button", { name: /first job/ })).toBeVisible().catch(async (e: Error) => {
    throw new Error(`${e.message}\nThe phone shows: ${await phone.locator("body").innerText()}\nThe computer knows these phones: ${JSON.stringify((await phones(page)).devices)}\nThe link, in milliseconds: ${wire.slice(-40).join(", ")}`);
  });

  // Removed on the computer, it is out at once and stays out.
  await page.getByRole("button", { name: "Phone", exact: true }).click();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(phone.getByRole("heading", { name: "This phone was removed" })).toBeVisible();
  await expect(dialog.getByText("No phone has been let in yet.")).toBeVisible();
  await phone.reload();
  await expect(phone.getByRole("heading", { name: "Use Keyser from this phone" })).toBeVisible();

  // Turned off, nothing listens any more.
  await dialog.getByRole("switch", { name: "Let phones connect" }).click();
  await expect(dialog.getByRole("button", { name: "Turn on" })).toBeVisible();
  await expect(phone.goto(`http://127.0.0.1:${state.port}/`)).rejects.toThrow();
  await browser.close();
});
