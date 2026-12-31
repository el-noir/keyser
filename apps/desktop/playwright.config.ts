import { defineConfig } from "@playwright/test";

// These tests start the built app, so run `bun run build` first. On Linux without a screen, run them under xvfb-run.
export default defineConfig({
  fullyParallel: true,
  testDir: "test/app",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  // Each test opens a window of its own. On a shared machine they take turns, because windows fight over the focus.
  workers: process.env.CI ? 1 : 4,
  use: { actionTimeout: 10_000 },
  reporter: "list",
});
