import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, say, test, type Desk } from "./support/app.ts";

const CLI = fileURLToPath(new URL("../../../../packages/cli/src/main.ts", import.meta.url));
const home = (desk: Desk) => join(desk.root, "..", "home");

/** Runs the terminal program as the same person: same home folder, same project. */
function keyser(desk: Desk, args: string[], typed = ""): Promise<string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/_API_KEY$|^KEYSER_/.test(k)) env[k] = v;
  Object.assign(env, { HOME: home(desk), USERPROFILE: home(desk), KEYSER_HOME: home(desk) });
  // Not the waiting kind: the stand-in model answers from this same process.
  return new Promise((resolve, reject) => {
    const child = execFile(process.env.KEYSER_BUN ?? "bun", [CLI, ...args], { cwd: desk.root, env, encoding: "utf8", timeout: 60_000 }, (error, out, err) => (error ? reject(new Error(`${error.message}\n${out}\n${err}`)) : resolve(out + err)));
    child.stdin?.end(typed);
  });
}

const sessions = (desk: Desk) => {
  const dir = join(home(desk), "sessions");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((d) => readdirSync(join(dir, d)).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(dir, d, f), "utf8")) as { id: string; title: string; messages: { role: string; text?: string }[] }));
};

test("closing the app in the middle of work keeps what was said and done", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.model.will({ tool: { name: "write", input: { path: "notes.txt", content: "kept\n" } } }, { say: `The first half of the answer is here. ${"and more ".repeat(400)}`, pace: 150 });
  const first = await desk.start();
  await say(first.page, "write the notes");
  await expect(first.page.getByText("The first half of the answer")).toBeVisible();
  await first.app.evaluate(({ dialog }) => {
    dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync;
  });
  await first.app.close();
  await expect.poll(() => sessions(desk).length).toBe(1);

  const { page } = await desk.start();
  const chat = page.getByRole("main", { name: "Chat" });
  await expect(page.getByRole("tab", { name: /write the notes/ })).toBeVisible();
  await expect(chat.getByText("write the notes")).toBeVisible();
  await expect(chat.locator(".step", { hasText: "notes.txt" })).toBeVisible();
  await expect(chat.getByText("The first half of the answer")).toBeVisible();
  desk.model.will({ say: "Carrying on." });
  await say(page, "go on");
  await expect(chat.getByText("Carrying on.")).toBeVisible();
});

test("several chats work at the same time without mixing", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  for (const name of ["alpha", "beta", "gamma"]) desk.model.when(`make ${name}`, { tool: { name: "write", input: { path: `${name}.txt`, content: `${name}\n` } }, wait: 300 }, { say: `Made ${name} for you. ${"word ".repeat(60)}`, pace: 20 });
  const { page } = await desk.start();
  const chat = page.getByRole("main", { name: "Chat" });
  await say(page, "make alpha");
  for (const name of ["beta", "gamma"]) {
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    await expect(page.getByText("What are we doing in shop?")).toBeVisible();
    await say(page, `make ${name}`);
  }
  for (const name of ["alpha", "beta", "gamma"]) {
    await page.getByRole("tab", { name: new RegExp(`make ${name}`) }).click();
    // When chats working side by side go wrong, what the chat shows instead says how.
    await expect(chat.getByText(`Made ${name} for you.`)).toBeVisible().catch(async (e: Error) => {
      throw new Error(`${e.message}\nThe chat shows: ${await chat.innerText()}\nThe model was asked ${desk.model.asked().length} times.`);
    });
    for (const other of ["alpha", "beta", "gamma"]) if (other !== name) await expect(chat.getByText(`Made ${other} for you.`)).toHaveCount(0);
    expect(desk.read(`${name}.txt`)).toBe(`${name}\n`);
  }
  await expect.poll(() => sessions(desk).map((s) => s.title).sort()).toEqual(["make alpha", "make beta", "make gamma"]);
});

test("the terminal and the app share conversations, keys and settings", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.model.will({ say: "Said in the terminal." });
  await keyser(desk, ["--plain"], "hello from the terminal\n/exit\n");
  const { page, app } = await desk.start();
  const chat = page.getByRole("main", { name: "Chat" });
  await page.getByRole("button", { name: /hello from the terminal/ }).click();
  await expect(chat.getByText("Said in the terminal.")).toBeVisible();
  desk.model.will({ say: "Said in the app." });
  await say(page, "and from the app");
  await expect(chat.getByText("Said in the app.")).toBeVisible();
  await app.close();
  desk.model.will({ say: "Back in the terminal." });
  const out = await keyser(desk, ["-c", "--plain"], "and back\n/exit\n");
  expect(out).toContain("Back in the terminal.");
  expect(desk.model.asked().at(-1)).toContain("Said in the app.");
  expect(await keyser(desk, ["config"])).toContain("lab/small");

  // Everything said in either place is there when the app opens the conversation again.
  const again = await desk.start();
  const talk = again.page.getByRole("main", { name: "Chat" });
  await again.page.getByRole("tab", { name: /hello from the terminal/ }).click();
  for (const words of ["hello from the terminal", "Said in the terminal.", "and from the app", "Said in the app.", "and back", "Back in the terminal."]) await expect(talk.getByText(words, { exact: true })).toBeVisible();
});

test("a chat whose program stops is opened again from where it was saved", async ({ desk }) => {
  test.skip(process.platform === "win32", "finds the program by its command line");
  desk.file("readme.md", "# shop\n");
  desk.model.will({ tool: { name: "write", input: { path: "notes.txt", content: "kept\n" } } }, { say: `The first half. ${"and more ".repeat(400)}`, pace: 150 });
  const { page } = await desk.start();
  const chat = page.getByRole("main", { name: "Chat" });
  await say(page, "write the notes");
  await expect(chat.getByText("The first half.")).toBeVisible();
  for (const pid of execFileSync("pgrep", ["-f", `serve chat --cwd ${desk.root}`], { encoding: "utf8" }).trim().split("\n")) process.kill(Number(pid), "SIGKILL");
  // Nobody has to do anything for it. What was going on is offered again, and nothing of it is gone.
  await expect(chat.getByText("This work was cut off", { exact: true })).toBeVisible();
  await expect(chat.getByText("write the notes")).toBeVisible();
  await expect(chat.locator(".step", { hasText: "notes.txt" })).toBeVisible();
  await expect(chat.getByText("The first half.")).toBeVisible();
  desk.model.will({ say: "Carrying on." });
  await say(page, "go on");
  await expect(chat.getByText("Carrying on.")).toBeVisible();
});

test("a remembered chat that is no longer saved says so, and a new one can be started", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.model.will({ say: "First answer." });
  const first = await desk.start();
  await say(first.page, "hello there");
  await expect(first.page.getByText("First answer.")).toBeVisible();
  await expect(first.page.getByTitle("Working")).toHaveCount(0);
  await first.app.close();
  rmSync(join(home(desk), "sessions"), { recursive: true });

  const { page } = await desk.start();
  await expect(page.getByText("This conversation is no longer saved on this computer.")).toBeVisible();
  await page.getByRole("button", { name: "Start a new chat" }).click();
  await expect(page.getByText("What are we doing in shop?")).toBeVisible();
});

test("what is added while Keyser works is answered apart from what came before", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.model.will({ say: "Thinking about it.", wait: 1200 }, { say: "Heard you." });
  const { page } = await desk.start();
  const chat = page.getByRole("main", { name: "Chat" });
  await say(page, "first of all");
  await expect(chat.getByText(/^Working, /)).toBeVisible();
  await say(page, "and also this");
  await expect(chat.getByText("Heard you.", { exact: true })).toBeVisible();
  await expect(chat.getByText("Thinking about it.", { exact: true })).toBeVisible();
  await expect(chat.getByText("and also this", { exact: true })).toBeVisible();
});
