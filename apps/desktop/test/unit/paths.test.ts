import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inside, named } from "../../src/main/paths.ts";

const top = realpathSync(mkdtempSync(join(tmpdir(), "keyser-paths-")));
const root = join(top, "project");
mkdirSync(join(root, "src"), { recursive: true });
mkdirSync(join(top, "secret"));
writeFileSync(join(top, "secret", "key"), "x");
// A junction needs no special rights on Windows.
symlinkSync(join(top, "secret"), join(root, "link"), "junction");
afterAll(() => rmSync(top, { recursive: true, force: true }));

test("files in the project are found, also ones that do not exist yet", async () => {
  expect(await inside(root, "src/a.ts")).toBe(join(root, "src", "a.ts"));
  expect(await inside(root, "")).toBe(root);
  expect(await inside(root, "..notes/new/deep.md")).toBe(join(root, "..notes", "new", "deep.md"));
  expect(named(root, join(root, "src", "a.ts"))).toBe("src/a.ts");
});

test("nothing leads out of the project, not even a link", async () => {
  for (const path of ["..", "../secret/key", "src/../../secret/key", join(top, "secret", "key"), "link/key", "link/new", "a\0b"]) await expect(inside(root, path)).rejects.toThrow("outside this project");
});

test("a link to something that does not exist is not followed", async () => {
  symlinkSync(join(top, "secret", "missing"), join(root, "broken"), "junction");
  await expect(inside(root, "broken")).rejects.toThrow("leads nowhere");
  await expect(inside(root, "broken/new.txt")).rejects.toThrow("leads nowhere");
});
