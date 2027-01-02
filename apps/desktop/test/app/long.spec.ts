// Long work: hundreds of steps in one message. `scripts/soak.ts` does the same with thousands and measures it.
import { expect, say, test } from "./support/app.ts";

test("work of hundreds of steps is shown from its first line to its last", async ({ desk }) => {
  // Windows takes half a second or so to start a command and to record the folder before it.
  const WINDOWS = process.platform === "win32";
  const STEPS = WINDOWS ? 120 : 400;
  test.setTimeout(240_000);
  desk.settings({ model: "lab/small", gate: "off", sandbox: "off", approvals: "full-auto" });
  let done = 0;
  desk.model.always("count with me", () => (++done > STEPS ? { say: "All counted." } : { tool: { name: "bash", input: { command: `echo number ${done}` } } }));
  const { page } = await desk.start();
  const chat = page.getByRole("main", { name: "Chat" });
  await say(page, "count with me");
  await expect(chat.getByText("All counted.")).toBeVisible({ timeout: WINDOWS ? 180_000 : 60_000 });
  await chat.getByRole("button", { name: /Worked for/ }).click();
  await expect(chat.locator(".step")).toHaveCount(STEPS);
  // Lines far from the screen are left out of the drawing until they come near it, and then they are all there.
  expect(await chat.locator(".steps > *").first().evaluate((e) => getComputedStyle(e).contentVisibility)).toBe("auto");
  for (const n of [1, STEPS / 2, STEPS]) {
    const line = chat.getByText(`echo number ${n}`, { exact: true });
    await line.scrollIntoViewIfNeeded();
    await expect(line).toBeInViewport();
  }
  // A line that was left out opens like any other.
  await chat.getByText("echo number 1", { exact: true }).click();
  await expect(chat.locator(".output")).toHaveText("number 1");
});
