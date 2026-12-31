import { expect, test } from "./support/app.ts";

test("one search box finds files and things to do, and controls say what they are", async ({ desk }) => {
  desk.file("src/cart.ts", "export const cart = 1;\n");
  desk.file("readme.md", "# shop\n");
  const { page } = await desk.start();
  await expect(page.getByRole("tree")).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("dialog", { name: "Search files and actions" });
  await expect(search.getByRole("option", { name: /New chat/ })).toBeVisible();
  await page.keyboard.type("car");
  await expect(search.getByRole("option").first()).toContainText("cart.ts");
  await page.keyboard.press("Enter");
  await expect(search).toBeHidden();
  await expect(page.locator(".pane-tab.file")).toContainText("cart.ts");

  await page.getByRole("button", { name: "Search files and actions" }).click();
  await page.keyboard.type("light col");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  // Escape closes a menu even after the focus has gone somewhere else.
  await page.getByRole("tab", { name: /New chat/ }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /^Close/ }).first()).toBeVisible();
  await page.getByLabel("Message").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();

  await page.getByRole("button", { name: "Terminal", exact: true }).hover();
  await expect(page.getByRole("tooltip")).toContainText("Terminal");
});
