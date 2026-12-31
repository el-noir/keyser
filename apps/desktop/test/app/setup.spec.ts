import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, say, test } from "./support/app.ts";

test("a new person opens a folder, gives a key, picks a model and gets an answer", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.settings({ gate: "off" });
  desk.providers({ lab: { wire: "openai", baseUrl: desk.model.url, keyEnv: "LAB_API_KEY" } });
  const { app, page } = await desk.start({ empty: true });
  await expect(page.getByText("Open a project")).toBeVisible();
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: [root] })) as typeof dialog.showOpenDialog;
  }, desk.root);
  await page.getByRole("button", { name: "Open folder" }).click();
  await page.getByRole("button", { name: /^lab/ }).click();
  await page.getByLabel("API key").fill("wrong-key");
  await page.getByRole("button", { name: "Save key" }).click();
  await expect(page.getByRole("alert")).toContainText("did not accept that key");
  await page.getByLabel("API key").fill("good-key");
  await page.getByRole("button", { name: "Save key" }).click();
  await page.getByRole("button", { name: "small" }).click();
  await expect(page.getByText("What are we doing in shop?")).toBeVisible();
  desk.model.will({ say: "Hello to you." });
  await say(page, "hello");
  await expect(page.getByText("Hello to you.")).toBeVisible();
  expect(JSON.parse(readFileSync(join(desk.root, "..", "home", "config.json"), "utf8"))).toMatchObject({ model: "lab/small" });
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
