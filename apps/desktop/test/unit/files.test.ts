import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allFiles, list } from "../../src/main/files.ts";
import { LISTED } from "../../src/shared/api.ts";

let root: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "keyser-files-")));
  mkdirSync(join(root, "many", "zz"), { recursive: true });
  for (let i = 0; i < LISTED + 500; i++) writeFileSync(join(root, "many", `file-${i}.txt`), "");
  for (const name of ["b.txt", "a10.txt", "a2.txt"]) writeFileSync(join(root, name), "");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("a folder with more files than anyone looks through is listed in part, its folders first", async () => {
  const many = await list(root, "many");
  expect(many).toHaveLength(LISTED + 1);
  expect(many[0]).toEqual({ name: "zz", path: "many/zz", folder: true });
  // A usual folder is in the order people count in.
  expect((await list(root, "")).map((e) => e.name)).toEqual(["many", "a2.txt", "a10.txt", "b.txt"]);
});

test("every file is known by name where there is no git", async () => {
  const all = await allFiles(root);
  expect(all).toHaveLength(LISTED + 503);
  expect(all).toContain("many/file-7.txt");
});
