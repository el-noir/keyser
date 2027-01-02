import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "./support/app.ts";

test("a terminal runs in the project, and the browser opens what it serves", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  const server = createServer((_, res) => void res.writeHead(200, { "content-type": "text/html" }).end("<title>Harbour Goods</title><h1>Your cart</h1>"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  desk.file("dev.mjs", `import { writeFileSync } from "node:fs";\nconsole.log("Local: http://localhost:${port}/");\nwriteFileSync("said.txt", process.cwd());\n`);
  const { app, page } = await desk.start();
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const terminal = page.locator(".xterm-rows");
  await expect(terminal).toContainText(/[>$#%]\s*$/);
  // Long enough to run over the end of the row, as a short command does after a long prompt.
  await page.keyboard.type(`node dev.mjs ${"long-".repeat(30)}`);
  await page.keyboard.press("Enter");
  await expect.poll(() => {
    try {
      return desk.read("said.txt");
    } catch {
      return "";
    }
  }).toContain("shop");
  await expect(page.locator(".pane-tab.terminal"), `named after the command in:\n${await terminal.innerText()}`).toContainText("node dev.mjs");
  await page.getByRole("button", { name: "Browser", exact: true }).click();
  await page.getByRole("button", { name: `localhost:${port}` }).click();
  await expect(page.locator(".pane-tab.browser")).toContainText("Harbour Goods");

  // The page is on its own: no bridge to the app, and no Node.
  const inside = await app.evaluate(async ({ webContents }) => {
    const web = webContents.getAllWebContents().find((w) => w.getType() === "webview")!;
    return web.executeJavaScript("[typeof window.keyser, typeof require, typeof process, document.querySelector('h1').textContent]") as Promise<string[]>;
  });
  expect(inside).toEqual(["undefined", "undefined", "undefined", "Your cart"]);
  server.close();
});

test("changes list every file that differs from the last commit", async ({ desk }) => {
  desk.file("src/a.ts", "export const a = 1;\n");
  desk.file("old.txt", "old\n");
  desk.commit();
  desk.file("src/a.ts", "export const a = 2;\n");
  desk.file("src/new.ts", "export const fresh = true;\nexport const more = 1;\n");
  const { page } = await desk.start();
  await page.getByRole("button", { name: "Changes" }).click();
  const changes = page.locator(".change-list");
  await expect(changes).toContainText("a.ts");
  await expect(changes.locator(".code-line.minus")).toContainText("a = 1");
  await expect(changes.locator(".code-line.plus").first()).toContainText("a = 2");
  await expect(page.locator(".head.summary")).toContainText(/2 changed files\s*main/);
  await expect(page.getByRole("button", { name: "Changes", exact: true })).toContainText("2");
  await expect(changes).toContainText("export const fresh = true;");
});

test("a program that prints without end is made to wait, and nothing it prints is thrown away", async ({ desk }) => {
  test.skip(process.platform === "win32", "prints with programs Windows does not have");
  const { page } = await desk.start();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.getByRole("button", { name: "Terminal" }).click();
  await page.locator(".xterm-helper-textarea").waitFor({ state: "attached" });
  await page.waitForTimeout(500);
  // More than the terminal is willing to hold at once. In quotes, because on a Mac `yes` repeats its first word only.
  await page.keyboard.type("yes 'a long line that goes on' | head -c 250000000; echo the e''nd\n");
  await expect(page.locator(".xterm-rows")).toContainText("the end", { timeout: 60_000 });
  expect(errors).toEqual([]);
  await page.keyboard.type("yes\n");
  await page.waitForTimeout(2000);
  await page.keyboard.press("Control+C");
  await page.keyboard.type("echo sto''pped\n");
  await expect(page.locator(".xterm-rows")).toContainText("stopped", { timeout: 5000 });
});

test("a terminal starts at the size it keeps, so that no shell draws its prompt over what it printed", async ({ desk }) => {
  test.skip(process.platform === "win32", "the shell is a script here");
  const [shell, sizes] = [join(desk.home, "shell.sh"), join(desk.home, "sizes.txt")];
  writeFileSync(shell, `#!/bin/bash\nstty size >> ${sizes}\ntrap 'stty size >> ${sizes}' WINCH\nprintf 'ready '\nfor i in $(seq 200); do sleep 0.02; done\n`, { mode: 0o755 });
  desk.env.SHELL = shell;
  desk.file("readme.md", "# shop\n");
  const { page } = await desk.start();
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  await expect(page.locator(".xterm-rows")).toContainText("ready");
  await page.waitForTimeout(1500);
  expect(readFileSync(sizes, "utf8").trim().split("\n")).toHaveLength(1);
});
