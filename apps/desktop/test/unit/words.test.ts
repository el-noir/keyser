import { expect, test } from "bun:test";
import { address, serversIn } from "../../src/renderer/features/browser/servers.ts";
import { find } from "../../src/renderer/lib/fuzzy.ts";
import { fileNamed } from "../../src/renderer/features/chat/projectFiles.ts";
import { duration, folderOf, money, nameOf, printed } from "../../src/renderer/lib/words.ts";

test("times, money and paths read naturally", () => {
  expect([0.2, 1, 48, 60, 66, 3600, 7380].map(duration)).toEqual(["1 second", "1 second", "48 seconds", "1 minute", "1 minute 6 seconds", "1 hour", "2 hours 3 minutes"]);
  expect([0, 0.004, 0.034, 1.5].map(money)).toEqual(["$0.00", "under $0.01", "$0.03", "$1.50"]);
  expect([nameOf("src/a.ts"), folderOf("src/a.ts"), nameOf("a.ts"), folderOf("a.ts")]).toEqual(["a.ts", "src", "a.ts", ""]);
});

test("a file is found by its name first, then by letters in order", () => {
  const files = ["src/components/CartRow.tsx", "src/cart.ts", "tests/cart.test.ts", "docs/car/thing.md"];
  expect(find(files, "cart.ts")[0]).toBe("src/cart.ts");
  expect(find(files, "crow")).toEqual(["src/components/CartRow.tsx"]);
  expect(find(files, "src\\cart")[0]).toBe("src/cart.ts");
  expect(find(files, "zzz")).toEqual([]);
});

test("what is typed in the address bar becomes an address", () => {
  expect(["3000", ":5173/cart", "localhost:80", "example.com/a", "http://x.y", ""].map(address)).toEqual(["http://localhost:3000", "http://localhost:5173/cart", "http://localhost:80", "https://example.com/a", "http://x.y", ""]);
  expect(address("how to")).toBe("https://duckduckgo.com/?q=how%20to");
});

test("servers are noticed through colours, and named the way a browser wants", () => {
  expect(serversIn("  Local: \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\n http://0.0.0.0:8000 https://example.com:443")).toEqual(["http://localhost:5173", "http://localhost:8000"]);
});

test("what a program printed is shown without its colour codes", () => {
  expect(printed("\x1b[0m\x1b[31mFAIL\x1b[0m  cart total\r\n  expected 90\x1b[2K\n")).toBe("FAIL  cart total\n  expected 90");
});

test("a file named in an answer is found in the project", () => {
  const files = new Set(["src/cart.ts", "src/components/Header.tsx", "docs/index.md", "site/index.md"]);
  expect(fileNamed("src/cart.ts", files)).toBe("src/cart.ts");
  expect(fileNamed("./src/cart.ts:12", files)).toBe("src/cart.ts");
  expect(fileNamed("Header.tsx", files)).toBe("src/components/Header.tsx");
  expect(fileNamed("index.md", files)).toBeUndefined();
  expect(fileNamed("item.quantity", files)).toBeUndefined();
  expect(fileNamed("npm test", files)).toBeUndefined();
});
