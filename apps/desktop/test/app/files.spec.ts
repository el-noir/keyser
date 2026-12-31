import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./support/app.ts";

test("files are opened, edited, saved, made and renamed", async ({ desk }) => {
  desk.file("src/a.ts", "export const a = 1;\n");
  desk.commit();
  const { page } = await desk.start();
  const tree = page.getByRole("tree");
  await tree.getByText("src", { exact: true }).click();
  await tree.getByText("a.ts").click();
  await expect(page.locator(".view-lines")).toContainText("export");
  await page.locator(".view-lines").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("export const b = 2;");
  await expect(page.getByTitle("Not saved")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTitle("Not saved")).toBeHidden();
  expect(desk.read("src/a.ts")).toContain("export const b = 2;");
  await expect(tree.getByRole("treeitem", { name: /a\.ts/ })).toContainText("M");

  // A change made elsewhere shows by itself, unless it would wipe out an edit.
  desk.file("src/a.ts", "export const elsewhere = 3;\n");
  await expect(page.locator(".view-lines")).toContainText("elsewhere");
  await page.locator(".view-lines").click();
  await page.keyboard.type("x");
  desk.file("src/a.ts", "export const other = 4;\n");
  await page.getByRole("button", { name: "Use the new version" }).click();
  await expect(page.locator(".view-lines")).toContainText("other");

  await page.getByRole("button", { name: "New file or folder" }).click();
  await page.getByRole("menuitem", { name: "New file" }).click();
  await page.getByLabel("Name").fill("notes/todo.md");
  await page.getByLabel("Name").press("Enter");
  await expect(page.locator("[data-tab-selected] b", { hasText: "todo.md" })).toBeVisible();
  expect(desk.read("notes/todo.md")).toBe("");
  await tree.getByText("todo.md").click();
  await tree.press("F2");
  await page.getByLabel("Name").fill("list.md");
  await page.getByLabel("Name").press("Enter");
  await expect(tree.getByText("list.md")).toBeVisible();
});

test("a renamed file keeps its tab and what was typed in it", async ({ desk }) => {
  desk.file("src/a.ts", "export const a = 1;\n");
  const { page } = await desk.start();
  const tree = page.getByRole("tree");
  await tree.getByText("src", { exact: true }).click();
  await tree.getByText("a.ts").click();
  await page.locator(".view-lines").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("// typed before the rename");
  await tree.getByText("a.ts").click();
  await tree.press("F2");
  await page.getByLabel("Name").fill("b.ts");
  await page.getByLabel("Name").press("Enter");
  await expect(page.locator("[data-tab-selected] b", { hasText: "b.ts" })).toBeVisible();
  await expect(page.locator(".view-lines")).toContainText("typed before the rename");
  await expect(page.getByTitle("Not saved")).toBeVisible();
  await page.locator(".view-lines").click();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTitle("Not saved")).toBeHidden();
  expect(desk.read("src/b.ts")).toContain("typed before the rename");
  expect(() => desk.read("src/a.ts")).toThrow();
});

test("nothing outside the project can be read or written", async ({ desk }) => {
  desk.file("in.txt", "in");
  mkdirSync(join(desk.root, "..", "secret"));
  writeFileSync(join(desk.root, "..", "secret", "key.txt"), "secret");
  const { page } = await desk.start();
  await expect(page.getByRole("tree")).toBeVisible();
  const tried = await page.evaluate(async () => {
    const said = (work: Promise<unknown>) => work.then(() => "worked", (e: Error) => e.message);
    return [await said(window.keyser.call("read", { path: "../secret/key.txt" })), await said(window.keyser.call("write", { path: "../secret/new.txt", text: "x" })), await said(window.keyser.call("openFolder", { root: "/" })), await said(window.keyser.call("read", { path: "in.txt" }))];
  });
  expect(tried).toEqual([expect.stringContaining("outside this project"), expect.stringContaining("outside this project"), expect.stringContaining("Pick this folder"), "worked"]);
});
