import { expect, test } from "bun:test";
import { oneAtATime } from "../../src/renderer/lib/turns.ts";

test("one runs at a time, and the last thing asked for is always done", async () => {
  const seen: number[] = [];
  let running = 0;
  let most = 0;
  const go = oneAtATime(async (n: number) => {
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, 15));
    seen.push(n);
    running--;
    if (n === 1) throw new Error("does not matter");
  });
  const first = go(1);
  for (const n of [2, 3, 4]) void go(n);
  await first;
  expect(seen).toEqual([1, 4]);
  expect(most).toBe(1);
  await go(5);
  expect(seen).toEqual([1, 4, 5]);
});
