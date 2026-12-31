import { expect, say, test } from "./support/app.ts";

const CART = "export function total(items: { price: number; quantity: number }[]) {\n  return items.reduce(\n    (sum, item) => sum + item.price,\n    0,\n  );\n}\n";
const FIX = { tool: { name: "edit", input: { path: "src/cart.ts", old: "sum + item.price,", new: "sum + item.price * item.quantity," } } };

test("a change is made, shown, opened, and taken back", async ({ desk }) => {
  desk.file("src/cart.ts", CART);
  desk.commit();
  desk.model.will({ tool: { name: "read", input: { path: "src/cart.ts" } } }, FIX, { say: "It ignored the **quantity**. Fixed." });
  const { page } = await desk.start();
  const chat = page.getByRole("main", { name: "Chat" });
  await say(page, "the cart adds up wrong");
  await expect(chat.getByText("Fixed.")).toBeVisible();
  expect(desk.read("src/cart.ts")).toContain("* item.quantity");
  await expect(page.getByRole("tab", { name: /the cart adds up wrong/ })).toBeVisible();
  await expect(chat.locator(".step", { hasText: "Edit" })).toContainText("+1");

  await chat.getByRole("button", { name: /cart\.ts src/ }).click();
  await expect(page.locator(".monaco-diff-editor .view-lines").last()).toContainText("item.quantity");
  await expect(page.getByRole("treeitem", { name: /cart\.ts/ })).toContainText("M");

  await chat.getByRole("button", { name: "Undo" }).click();
  await expect(chat.getByRole("button", { name: "Bring it back" })).toBeVisible();
  expect(desk.read("src/cart.ts")).toBe(CART);
  await chat.getByRole("button", { name: "Bring it back" }).click();
  await expect(chat.getByRole("button", { name: "Undo" })).toBeVisible();
  expect(desk.read("src/cart.ts")).toContain("* item.quantity");
});

test("commands wait for an answer, given with the keyboard or in words", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.model.will({ tool: { name: "bash", input: { command: "echo one > one.txt" } } }, { tool: { name: "bash", input: { command: "echo two > two.txt" } } }, { tool: { name: "bash", input: { command: "echo three > three.txt" } } }, { say: "All done." });
  const { page } = await desk.start();
  await say(page, "make the files");
  const ask = page.getByRole("group", { name: "Run this command?" });
  await expect(ask).toContainText("echo one > one.txt");
  await expect(page.getByTitle("Waiting for your answer")).toBeVisible();
  await expect(ask.getByRole("button", { name: /Run it/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(ask).toContainText("echo two > two.txt");
  await expect(ask.getByRole("button", { name: /Run it/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(ask).toContainText("echo three > three.txt");
  await say(page, "call it four.txt");
  await expect(page.getByText("All done.")).toBeVisible();
  expect(desk.read("one.txt")).toContain("one");
  for (const name of ["two.txt", "three.txt"]) expect(() => desk.read(name)).toThrow();
});

test("going back restores the files and puts the message back in the box", async ({ desk }) => {
  desk.file("src/cart.ts", CART);
  desk.model.will(FIX, { say: "Fixed." });
  const { page } = await desk.start();
  await say(page, "fix the total");
  await expect(page.getByText("Fixed.")).toBeVisible();
  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: "Go back to here" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Go back" }).click();
  await expect(page.getByLabel("Message")).toHaveValue("fix the total");
  expect(desk.read("src/cart.ts")).toBe(CART);
});

test("work can be stopped, and chats are there again after a restart", async ({ desk }) => {
  desk.file("readme.md", "# shop\n");
  desk.model.will({ say: "First answer." }, { say: "Too late.", wait: 60_000 });
  const first = await desk.start();
  await say(first.page, "hello there");
  await expect(first.page.getByText("First answer.")).toBeVisible();
  await say(first.page, "and again");
  await expect(first.page.getByText(/^Working, /)).toBeVisible();
  // The model has been asked and is taking its time: this is the work that gets stopped.
  await expect.poll(() => desk.model.left()).toBe(0);
  await first.page.getByRole("button", { name: "Stop" }).click();
  await expect(first.page.getByText(/^Stopped\./)).toBeVisible();
  await first.page.getByRole("button", { name: "New chat", exact: true }).click();
  await expect(first.page.getByText("What are we doing in shop?")).toBeVisible();
  await expect(first.page.getByTitle("Working")).toHaveCount(0);
  await first.app.close();

  const { page } = await desk.start();
  await page.getByRole("tab", { name: /hello there/ }).click();
  await expect(page.getByText("First answer.")).toBeVisible();
  desk.model.will({ say: "Still here." });
  await say(page, "are you there?");
  await expect(page.getByText("Still here.")).toBeVisible().catch(async (e: Error) => {
    throw new Error(`${e.message}\nThe window shows: ${(await page.locator("body").innerText()).replaceAll("\n", " | ")}\nThe model was asked ${desk.model.asked().length} times, last: ${desk.model.asked().at(-1)?.slice(-300)}`);
  });
});

test("an answer shows its code and files, and a file added to a message can be taken out again", async ({ desk }) => {
  desk.file("src/cart.ts", CART);
  desk.commit();
  desk.model.will({ tool: { name: "bash", input: { command: "printf '\\033[31mred\\033[0m words'" } } }, { say: "Look at `src/cart.ts`:\n\n```ts\nconst total = 1;\n```" });
  const { page } = await desk.start();
  const chat = page.getByRole("main", { name: "Chat" });
  const box = page.getByLabel("Message");
  await box.fill("why is it wrong @src/cart.ts ");
  await expect(chat.getByRole("list", { name: "Files added" })).toContainText("cart.ts");
  await chat.getByRole("button", { name: "Remove cart.ts" }).click();
  await expect(box).toHaveValue("why is it wrong ");
  await box.press("Enter");
  await page.getByRole("group", { name: "Run this command?" }).getByRole("button", { name: /Run it/ }).click();
  await expect(chat.locator(".code-block")).toContainText("TypeScript");
  await expect(chat.getByText(/^Worked for /)).toBeVisible();

  await chat.locator(".step", { hasText: "Run" }).click();
  await expect(chat.locator(".output")).toHaveText(/^red words/);
  await chat.getByRole("link", { name: "src/cart.ts" }).last().click();
  await expect(page.getByRole("tab", { name: /cart\.ts/ })).toBeVisible();
});
