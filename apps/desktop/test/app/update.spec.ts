import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "./support/app.ts";

/** Where pictures for people go, when asked for. */
const SHOTS = process.env.KEYSER_SHOTS;
const shot = async (page: import("@playwright/test").Page, name: string) => void (SHOTS && (await page.screenshot({ path: join(SHOTS, name) })));

test("a newer version is offered at the side and in settings, with the keyser command for terminals", async ({ desk }) => {
  const release = createServer((_, res) => res.setHeader("content-type", "application/json").end(JSON.stringify({ tag_name: "v99.0.0" })));
  await new Promise<void>((ready) => release.listen(0, "127.0.0.1", ready));
  // A build machine is not told about new versions, so this stands for a person's own computer.
  Object.assign(desk.env, { CI: "", KEYSER_UPDATE_URL: `http://127.0.0.1:${(release.address() as AddressInfo).port}/latest` });
  desk.file("readme.md", "# shop\n");
  const { app, page } = await desk.start();
  const update = page.getByRole("button", { name: "Update", exact: true });
  await expect(update).toBeVisible();
  await shot(page, "update-available.png");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByText("Keyser 99.0.0 is out")).toBeVisible();
  await expect(page.getByRole("button", { name: "Update to 99.0.0" })).toBeVisible();
  await expect(page.getByText(/^The keyser command/)).toBeVisible();
  await page.getByText(/^The keyser command/).scrollIntoViewIfNeeded();
  await shot(page, "update-settings.png");
  // Only a copy run from its source is taken further: an installed one would really replace itself.
  if (!process.env.KEYSER_APP_PROGRAM) {
    await app.evaluate(({ shell }) => {
      shell.openExternal = () => Promise.resolve();
    });
    await page.getByRole("button", { name: "Update to 99.0.0" }).click();
    await page.getByRole("button", { name: "Update", exact: true }).last().click();
    await expect(page.getByText("cannot replace itself")).toBeVisible();
  }
  release.close();
});

test("a Claude sign-in found in Claude Code is named, and another account can be signed in to", async ({ desk }) => {
  mkdirSync(join(desk.home, ".claude"));
  writeFileSync(join(desk.home, ".claude", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "at", refreshToken: "rt", expiresAt: Date.now() + 3_600_000 } }));
  Object.assign(desk.env, { KEYSER_CLAUDE_AUTH_URL: "http://127.0.0.1:9/authorize", KEYSER_CLAUDE_TOKEN_URL: "http://127.0.0.1:9/token" });
  desk.settings({ gate: "off" });
  desk.file("readme.md", "# shop\n");
  const { app, page } = await desk.start();
  await app.evaluate(({ shell }) => {
    shell.openExternal = () => Promise.resolve();
  });
  await page.getByRole("button", { name: /^Claude plan/ }).click();
  await expect(page.getByText("Claude Code is already signed in")).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with the Claude Code sign-in" })).toBeVisible();
  await shot(page, "claude-found.png");
  await page.getByRole("button", { name: /Sign in with a different account/ }).click();
  await expect(page.getByLabel("Authorization code")).toBeVisible();
  await shot(page, "claude-own-sign-in.png");
});
