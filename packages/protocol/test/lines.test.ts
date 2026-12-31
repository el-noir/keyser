import { expect, test } from "bun:test";
import { lineReader, toLine } from "../src/lines.ts";

test("messages survive being cut anywhere, and stray output is set aside", () => {
  const got: unknown[] = [];
  const odd: string[] = [];
  const read = lineReader((m) => got.push(m), (l) => odd.push(l));
  const sent = toLine({ a: "two\nlines" }) + "a stray warning\n" + toLine({ b: "é" });
  for (const piece of sent) read(piece);
  expect(got).toEqual([{ a: "two\nlines" }, { b: "é" }]);
  expect(odd).toEqual(["a stray warning"]);
});
