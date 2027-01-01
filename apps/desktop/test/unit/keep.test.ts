import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readKept, writeKept } from "../../src/main/keep.ts";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "keyser-keep-"));
  file = join(dir, "deep", "app.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a damaged file is read as it was one version earlier", () => {
  expect(readKept(file)).toBeUndefined();
  writeKept(file, '{"n":1}');
  writeKept(file, '{"n":2}');
  expect(readKept(file)).toEqual({ n: 2 });
  for (const half of ["", '{"n":', "null", '"text"']) {
    writeFileSync(file, half);
    expect(readKept(file)).toEqual({ n: 1 });
  }
  // The next time it is written it is whole again.
  writeKept(file, '{"n":3}');
  expect(readKept(file)).toEqual({ n: 3 });
});

test("a version that cannot be written leaves the one before it alone", () => {
  writeKept(file, '{"n":1}');
  // Stands in for a disk that is full: the new version has nowhere to go.
  mkdirSync(`${file}.new`);
  expect(() => writeKept(file, '{"n":2}')).toThrow();
  expect(readFileSync(file, "utf8")).toBe('{"n":1}');
  expect(existsSync(`${file}.new`)).toBe(true);
});
