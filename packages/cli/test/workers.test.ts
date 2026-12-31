import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bringBack } from "../src/session/workers.ts";

const dirs: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "keyser-workers-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// Making a link needs a special right on Windows.
test.skipIf(process.platform === "win32")("bringing work back never reads or writes through a link", () => {
  const [cwd, copy, keep, outside] = [tmp(), tmp(), tmp(), tmp()];
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  writeFileSync(join(outside, "theirs.txt"), "untouched\n");
  // The worker replaced a file with a link to a file outside its copy.
  writeFileSync(join(cwd, "a.txt"), "a\n");
  symlinkSync(join(outside, "secret.txt"), join(copy, "a.txt"));
  // The project has a folder that is a link to somewhere else, and the worker wrote "into" it.
  symlinkSync(outside, join(cwd, "out"));
  mkdirSync(join(copy, "out"));
  writeFileSync(join(copy, "out", "theirs.txt"), "changed\n");
  writeFileSync(join(copy, "b.txt"), "b\n");
  const back = bringBack({ cwd, copy, keep, base: (path) => (path === "a.txt" ? Buffer.from("a\n") : undefined), changes: [{ path: "a.txt", status: "changed", added: 1, removed: 1 }, { path: "out/theirs.txt", status: "changed", added: 1, removed: 1 }, { path: "b.txt", status: "new", added: 1, removed: 0 }] });
  expect(back).toEqual({ applied: ["b.txt"], merged: [], clashes: [], links: ["a.txt", "out/theirs.txt"] });
  expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("a\n");
  expect(readFileSync(join(outside, "theirs.txt"), "utf8")).toBe("untouched\n");
  expect(existsSync(join(cwd, "b.txt"))).toBe(true);
});
