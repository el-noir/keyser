import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allFiles, list, read, write } from "../../src/main/files.ts";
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

test("a file is written over where it is, shorter or longer, and its letters are not damaged", async () => {
  const at = join(root, "notes.txt");
  writeFileSync(at, "a longer text than what comes next\n", { mode: 0o640 });
  const { ino } = statSync(at);
  for (const text of ["short é\n", "and then much longer than before, by far\n", ""]) {
    await write(root, "notes.txt", text);
    expect(readFileSync(at, "utf8")).toBe(text);
  }
  expect(statSync(at).ino).toBe(ino);
  // "café" as older programs write it. Shown as far as it goes, but never saved over.
  const old = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
  writeFileSync(at, old);
  expect(await read(root, "notes.txt")).toMatchObject({ kind: "text" });
  expect(await write(root, "notes.txt", "caf\ufffd!").catch((e: Error) => e.message)).toContain("would damage");
  expect(readFileSync(at)).toEqual(old);
});
