import { expect, say, test } from "./support/app.ts";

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
