import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ElectronApplication } from "@playwright/test";
import { expect, say, test, type Desk } from "./support/app.ts";

const pickFolder = (app: ElectronApplication, root: string) => app.evaluate(({ dialog }, folder) => {
  dialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
}, root);
const savedModel = (desk: Desk) => JSON.parse(readFileSync(join(desk.root, "..", "home", "config.json"), "utf8")) as { model?: string };

test("a new person gives a key, picks a model, opens a folder and gets an answer", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.settings({ gate: "off" });
  desk.providers({ lab: { wire: "openai", baseUrl: desk.model.url, keyEnv: "LAB_API_KEY" } });
  const { app, page } = await desk.start({ empty: true });
  // The model comes first: nothing asks for a folder before there is someone to answer.
  await expect(page.getByRole("heading", { name: "Welcome to Keyser" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Setup steps" }).locator("[aria-current=step]")).toContainText("Connect a model");
  await page.getByRole("button", { name: /^lab/ }).click();
  await page.getByLabel("API key").fill("wrong-key");
  await page.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("alert")).toContainText("did not accept that key");
  await page.getByLabel("API key").fill("good-key");
  await page.getByRole("button", { name: "Check and save" }).click();
  await page.getByRole("button", { name: "small" }).click();
  await expect(page.getByRole("heading", { name: "Open a project" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Setup steps" })).toContainText("small, answered in");
  await pickFolder(app, desk.root);
  await page.getByRole("button", { name: "Choose a folder" }).click();
  await expect(page.getByRole("heading", { name: "What should Keyser do first in shop?" })).toBeVisible();
  await page.getByRole("button", { name: /I will type my own/ }).click();
  await expect(page.getByText("What are we doing in shop?")).toBeVisible();
  desk.model.will({ say: "Hello to you." });
  await say(page, "hello");
  await expect(page.getByText("Hello to you.")).toBeVisible();
  expect(savedModel(desk)).toMatchObject({ model: "lab/small" });
});

test("the first task a new person picks is sent for them", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.settings({ gate: "off" });
  // Started on a folder, with a model server already running: two of the three steps have nothing to ask.
  const { page } = await desk.start();
  await expect(page.getByRole("region", { name: "Ready on this computer" }).getByRole("button", { name: /^lab/ })).toBeVisible();
  await page.getByRole("button", { name: /^lab/ }).click();
  await page.getByRole("button", { name: "small" }).click();
  await expect(page.getByRole("heading", { name: "What should Keyser do first in shop?" })).toBeVisible();
  desk.model.will({ say: "It is a shop." });
  await page.getByRole("button", { name: /Show me around this project/ }).click();
  await expect(page.getByText("Read this project and tell me in a few lines")).toBeVisible();
  await expect(page.getByText("It is a shop.")).toBeVisible();
});

test("an empty folder is offered something to build", async ({ desk }) => {
  desk.settings({ gate: "off" });
  const { page } = await desk.start();
  await page.getByRole("button", { name: /^lab/ }).click();
  await page.getByRole("button", { name: "small" }).click();
  await expect(page.getByRole("button", { name: /Build something small here/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Show me around/ })).toHaveCount(0);
});

test("a model that fails its test can be tried again or kept, and a finished step can be gone back to", async ({ desk }) => {
  desk.settings({ gate: "off" });
  const { page } = await desk.start();
  await page.getByRole("button", { name: /^lab/ }).click();
  desk.model.will({ fail: 404 });
  await page.getByRole("button", { name: "large" }).click();
  await expect(page.getByRole("alert")).toContainText("large did not pass the test");
  expect(savedModel(desk).model).toBeUndefined();
  await page.getByRole("button", { name: "Use it anyway" }).click();
  await expect(page.getByRole("heading", { name: /What should Keyser do first/ })).toBeVisible();
  expect(savedModel(desk)).toMatchObject({ model: "lab/large" });
  await page.getByRole("navigation", { name: "Setup steps" }).getByRole("button", { name: /Connect a model/ }).click();
  await page.getByRole("button", { name: /^lab/ }).click();
  await page.getByRole("button", { name: "small" }).click();
  await expect(page.getByRole("navigation", { name: "Setup steps" })).toContainText("small, answered in");
  expect(savedModel(desk)).toMatchObject({ model: "lab/small" });
});

test("the models most people want are offered first, and the rest can be searched", async ({ desk }) => {
  desk.settings({ gate: "off" });
  desk.providers({ anthropic: { wire: "openai", baseUrl: desk.model.url } });
  desk.model.offers("claude-3-5-haiku-20241022", "claude-opus-4-1-20250805", "claude-sonnet-4-20250514", "claude-sonnet-4-5-20250929");
  const { page } = await desk.start();
  await page.getByRole("button", { name: /^Anthropic/ }).click();
  const top = page.getByRole("region", { name: "Suggested" }).getByRole("button");
  await expect(top).toHaveText(["claude-sonnet-4-5-20250929", "claude-opus-4-1-20250805", "claude-3-5-haiku-20241022"]);
  await expect(top.first()).toBeFocused();
  await page.getByLabel("Find a model").fill("sonnet-4-2");
  await expect(page.getByRole("region", { name: "Suggested" })).toHaveCount(0);
  await page.getByLabel("Find a model").press("Enter");
  await expect(page.getByRole("heading", { name: /What should Keyser do first/ })).toBeVisible();
  expect(savedModel(desk)).toMatchObject({ model: "anthropic/claude-sonnet-4-20250514" });
});

test("someone who already has a model is not walked through setup", async ({ desk }) => {
  const { page } = await desk.start({ empty: true });
  await expect(page.getByRole("heading", { name: "Open a project" })).toBeVisible();
  await expect(page.getByText("Answers come from small")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Setup steps" })).toHaveCount(0);
});

test("settings are saved where the terminal keeps them", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  const { page } = await desk.start();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: /^Words/ }).click();
  await page.getByRole("menuitem", { name: /Everyday/ }).click();
  await expect(page.getByRole("button", { name: "Words: Everyday" })).toBeVisible();
  expect(JSON.parse(readFileSync(join(desk.root, "..", "home", "config.json"), "utf8"))).toMatchObject({ words: "plain" });
  await page.getByRole("button", { name: "Colours" }).click();
  await page.getByRole("menuitem", { name: "Light" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});
