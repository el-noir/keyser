import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ElectronApplication } from "@playwright/test";
import { expect, say, test } from "./support/app.ts";

const SHOP = `<!doctype html><title>Harbour Goods</title><h1>Your cart</h1>
<p id="count">0 items</p>
<button onclick="n = (window.n || 0) + 1; document.getElementById('count').textContent = n + (n === 1 ? ' item' : ' items')">Add to cart</button>
<label>Coupon <input id="coupon" oninput="document.title = 'Coupon ' + this.value"></label>`;

async function shop(): Promise<{ server: Server; url: string }> {
  const server = createServer((_, res) => void res.writeHead(200, { "content-type": "text/html" }).end(SHOP));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://localhost:${(server.address() as AddressInfo).port}/` };
}

/** Runs script in the one web page the Browser panel shows. */
const inPage = (app: ElectronApplication, script: string) =>
  app.evaluate(async ({ webContents }, code) => {
    const web = webContents.getAllWebContents().find((w) => w.getType() === "webview");
    return web ? ((await web.executeJavaScript(code)) as string) : "no page";
  }, script);

test("the agent works in the Browser panel, where the person sees it, and its screenshot shows in the chat", async ({ desk }) => {
  const { server, url } = await shop();
  desk.settings({ model: "lab/small", gate: "off", sandbox: "off", approvals: "full-auto" });
  desk.model.will(
    { tool: { name: "browser", input: { action: "open", url } } },
    { tool: { name: "browser", input: { action: "click", target: "Add to cart" } } },
    { tool: { name: "browser", input: { action: "type", target: "Coupon", text: "SPRING" } } },
    { tool: { name: "browser", input: { action: "screenshot" } } },
    { say: "The cart holds one item." },
  );
  const { app, page } = await desk.start();
  await say(page, "open the shop and add one thing");
  await expect(page.locator(".chat")).toContainText("The cart holds one item.");

  // The page the agent used is the one in the panel: what it clicked and typed is there to see.
  await expect(page.locator(".pane-tab.browser")).toContainText("Coupon SPRING");
  expect(await inPage(app, "document.getElementById('count').textContent")).toBe("1 item");
  await expect(page.locator(".agent-bar")).toContainText("Keyser's page for");
  // The person's keyboard was in the message box all along. Nothing the agent typed landed there.
  expect(await inPage(app, "document.getElementById('coupon').value")).toBe("SPRING");
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("");

  // The screenshot is a picture in the conversation, not a line of words.
  const picture = page.locator(".pictures img");
  await expect(picture).toBeVisible();
  expect(await picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(100);
  await expect(page.locator(".pictures figcaption")).toContainText("Screenshot of localhost");
  await picture.click();
  await expect(page.getByRole("dialog", { name: /Screenshot/ })).toBeVisible();
  await page.keyboard.press("Escape");

  // The model was told where it is, and got the page as text with its buttons numbered.
  const asked = desk.model.asked();
  expect(asked[0]).toContain("in the Keyser desktop app");
  expect(asked[0]).not.toContain("working in a terminal");
  expect(asked[0]).toContain("Browser panel of the Keyser desktop app");
  expect(asked[1]).toContain('button \\"Add to cart\\"');
  expect(asked.at(-1)).toContain("The user sees this picture in the conversation");
  server.close();
});

test("the person can take the page over, and the agent waits until it is handed back", async ({ desk }) => {
  const { server, url } = await shop();
  desk.settings({ model: "lab/small", gate: "off", sandbox: "off", approvals: "full-auto" });
  desk.model.will(
    { tool: { name: "browser", input: { action: "open", url } } },
    { wait: 2500, tool: { name: "browser", input: { action: "click", target: "Add to cart" } } },
    { say: "Added." },
  );
  const { app, page } = await desk.start();
  await say(page, "add one thing to the cart");
  await expect(page.locator(".pane-tab.browser")).toContainText("Harbour Goods");
  await expect(page.locator(".agent-bar")).toContainText("Keyser is working in this page");
  await page.getByRole("button", { name: "Take over" }).click();
  await expect(page.locator(".agent-bar")).toContainText("You have this page");

  // The agent's click does not happen while the person has the page.
  await expect(page.locator(".chat")).toContainText("Waiting for you to hand the browser back");
  expect(await inPage(app, "document.getElementById('count').textContent")).toBe("0 items");
  await inPage(app, "document.querySelector('button').click(); ''");
  await page.getByRole("button", { name: "Hand back" }).click();

  await expect(page.locator(".chat")).toContainText("Added.");
  expect(await inPage(app, "document.getElementById('count').textContent")).toBe("2 items");
  expect(desk.model.asked().at(-1)).toContain("has now handed it back");
  server.close();
});

test("a closed page is opened again the next time the agent needs it", async ({ desk }) => {
  const { server, url } = await shop();
  desk.settings({ model: "lab/small", gate: "off", sandbox: "off", approvals: "full-auto" });
  desk.model.will({ tool: { name: "browser", input: { action: "open", url } } }, { say: "It is open." });
  const { page } = await desk.start();
  await say(page, "open the shop");
  await expect(page.locator(".chat")).toContainText("It is open.");
  await page.locator(".pane-tab.browser").getByRole("button").click();
  await expect(page.locator(".pane-tab.browser")).toHaveCount(0);

  desk.model.will({ tool: { name: "browser", input: { action: "open", url } } }, { say: "Open once more." });
  await say(page, "again please");
  await expect(page.locator(".chat")).toContainText("Open once more.");
  await expect(page.locator(".pane-tab.browser")).toContainText("Harbour Goods");
  server.close();
});

test("a page that crashes is loaded again, and the agent goes on in it", async ({ desk }) => {
  const { server, url } = await shop();
  desk.settings({ model: "lab/small", gate: "off", sandbox: "off", approvals: "full-auto" });
  desk.model.will({ tool: { name: "browser", input: { action: "open", url } } }, { say: "It is open." });
  const { app, page } = await desk.start();
  await say(page, "open the shop");
  await expect(page.locator(".chat")).toContainText("It is open.");
  await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((w) => w.getType() === "webview")!.forcefullyCrashRenderer());
  desk.model.will({ tool: { name: "browser", input: { action: "read" } } }, { tool: { name: "browser", input: { action: "click", target: "Add to cart" } } }, { say: "Added." });
  await say(page, "add one");
  await expect(page.locator(".chat")).toContainText("Added.");
  expect(await inPage(app, "document.getElementById('count').textContent")).toBe("1 item");
  server.close();
});
