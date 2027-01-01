import { expect, test } from "bun:test";
import { lstatSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeWhole } from "../src/write.ts";
import { tmp } from "./helpers.ts";

test("a file is replaced whole, keeps who may read it, and leaves nothing beside it", () => {
  const dir = tmp();
  const path = join(dir, "keys.json");
  writeWhole(path, "one", 0o600);
  writeWhole(path, "two");
  expect(readFileSync(path, "utf8")).toBe("two");
  if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(readdirSync(dir)).toEqual(["keys.json"]);
  expect(() => writeWhole(join(dir, "gone", "x"), "x")).toThrow("ENOENT");
});

test.skipIf(process.platform === "win32")("settings that are a link to a file kept elsewhere stay a link", () => {
  const dir = tmp();
  writeFileSync(join(dir, "real.json"), "old");
  symlinkSync(join(dir, "real.json"), join(dir, "settings.json"));
  writeWhole(join(dir, "settings.json"), "new");
  expect(lstatSync(join(dir, "settings.json")).isSymbolicLink()).toBe(true);
  expect(readFileSync(join(dir, "real.json"), "utf8")).toBe("new");
});
