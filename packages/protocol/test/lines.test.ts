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

test("a value that is no message, and a message that cannot be used, do not stop the ones after them", () => {
  const got: unknown[] = [];
  const odd: string[] = [];
  const read = lineReader<{ n: number }>((m) => {
    if (m.n === 2) throw new Error("No two");
    got.push(m.n);
  }, (l) => odd.push(l));
  read('null\n7\n"x"\n{"n":1}\n{"n":2}\n{"n":3}\n');
  expect(got).toEqual([1, 3]);
  expect(odd).toEqual(["null", "7", '"x"', 'No two, in: {"n":2}']);
});

test("a very long line is read in the time it takes to arrive", () => {
  const got: { text: string }[] = [];
  const read = lineReader<{ text: string }>((m) => got.push(m));
  const line = toLine({ text: "x".repeat(40_000_000) });
  const from = performance.now();
  for (let at = 0; at < line.length; at += 16_384) read(line.slice(at, at + 16_384));
  expect(got[0]!.text).toHaveLength(40_000_000);
  // Joining the whole line again for every piece of it took minutes.
  expect(performance.now() - from).toBeLessThan(5000);
});

test("a line that never ends is dropped, and reading goes on after it", () => {
  const got: unknown[] = [];
  const odd: string[] = [];
  const read = lineReader((m) => got.push(m), (l) => odd.push(l), 1000);
  for (let i = 0; i < 50; i++) read("x".repeat(100));
  read('y\n{"n":1}\n');
  expect(got).toEqual([{ n: 1 }]);
  expect(odd).toEqual(["A line far too long to be a message was left out."]);
});
