import { expect, test } from "bun:test";
import { calls } from "../src/calls.ts";
import { toLine } from "../src/lines.ts";

function setup() {
  const sent: { id: number; method: string }[] = [];
  const events: unknown[] = [];
  const quiet: number[] = [];
  const c = calls<unknown>({ write: (line) => sent.push(JSON.parse(line)), onEvent: (e) => events.push(e), onQuiet: (ms) => quiet.push(ms), beatMs: 20 });
  return { c, sent, events, quiet };
}
const failure = (p: Promise<unknown>) => p.then(() => "", (e: Error) => e.message);

test("each answer reaches the request it belongs to, and a late or unknown one reaches nobody", async () => {
  const { c, sent, events } = setup();
  const [a, b] = [c.call("a"), c.call("b")];
  c.read(toLine({ id: 2, result: "B" }) + toLine({ id: 99, result: "?" }) + toLine({ nothing: true }) + toLine({ event: { type: "x" } }) + toLine({ id: 1, error: "no" }) + toLine({ id: 1, result: "late" }));
  expect(await b).toBe("B");
  expect(await failure(a)).toBe("no");
  expect(events).toEqual([{ type: "x" }]);
  expect(sent.map((m) => m.method)).toEqual(["a", "b"]);
});

test("a result is handed over before what was printed after it", async () => {
  const { c, events } = setup();
  const order: unknown[] = [];
  const opened = c.call("open", {}, (name) => order.push(name, events.length));
  c.read(toLine({ id: 1, result: "chat-1" }) + toLine({ event: 1 }));
  expect(await opened).toBe("chat-1");
  expect(order).toEqual(["chat-1", 0]);
});

test("a program that owes an answer is asked whether it is there, and one that owes nothing is left alone", async () => {
  const { c, sent, quiet } = setup();
  await Bun.sleep(70);
  expect(sent).toEqual([]);
  const call = c.call("slow");
  await Bun.sleep(110);
  expect(sent.filter((m) => m.method === "ping")).toHaveLength(1);
  expect(quiet.length).toBeGreaterThan(1);
  expect(quiet).toEqual(quiet.toSorted((a, b) => a - b));
  c.read(toLine({ id: 0, result: null }));
  expect(quiet.at(-1)).toBe(0);
  c.read(toLine({ id: 1, result: 1 }));
  await call;
  const before = sent.length;
  await Bun.sleep(70);
  expect(sent).toHaveLength(before);
  // Known to be at work, it is watched with no request open.
  c.busy(true);
  await Bun.sleep(70);
  expect(sent.length).toBeGreaterThan(before);
  c.end("");
});

test("the end of the program fails what waits and what is asked afterwards", async () => {
  const { c, sent, quiet } = setup();
  const open = c.call("send");
  expect(c.open()).toEqual(["send"]);
  c.end("It stopped.");
  expect(await failure(open)).toBe("It stopped.");
  expect(await failure(c.call("send"))).toBe("It stopped.");
  await Bun.sleep(50);
  expect([sent.length, quiet]).toEqual([1, []]);
});
