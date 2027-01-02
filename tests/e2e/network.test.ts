// A bad connection and a provider in trouble, met by the real program: the work carries on, the answer is there once,
// and the person is told in plain words. Waits that are seconds in real use are milliseconds here (KEYSER_BACKOFF_MS).
import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { withDelta } from "../../packages/protocol/src/messages.ts";
import { app } from "../support/app.ts";
import { desk } from "../support/keyser.ts";
import { task, type Fault } from "../support/standin.ts";

let d: ReturnType<typeof desk>;
afterEach(() => d?.close());

type Wire = "lab" | "claudelab";
const WIRES: Wire[] = ["lab", "claudelab"];
const ANSWER = "It says hello to the whole world.";
const read = { name: "read", input: { path: "a.txt" } };
const env = (unit: number) => ({ LAB_KEY: "test-key", KEYSER_BACKOFF_MS: String(unit) });
/** An error sent in the middle of an answer, in each provider's own form. */
const sent: Record<Wire, (type: string, code: number) => string> = {
  lab: (_type, code) => `data: ${JSON.stringify({ error: { code, message: "Provider returned error" } })}\n\n`,
  claudelab: (type) => `event: error\ndata: ${JSON.stringify({ type: "error", error: { type, message: "Overloaded" } })}\n\n`,
};
/** How many events of an answer go by before a few of its words have been shown. */
const SHOWN: Record<Wire, number> = { lab: 3, claudelab: 5 };

/** Runs one small task in which the chosen request goes wrong. The step before it is work that must not be lost. */
async function run(wire: Wire, fault: (nth: number) => Fault | undefined, unit = 5) {
  d = desk();
  d.file("a.txt", "hello\n");
  d.model.control.fault = (_request, nth) => fault(nth);
  return d.keyser(["run", "--model", `${wire}/small`, "--no-gate", "-p", task("Read it", [read, ANSWER])], undefined, env(unit));
}
/** The events of the one run there was. */
function events(): { type: string; [key: string]: unknown }[] {
  const found = readdirSync(d.home, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("events.jsonl"));
  return found.flatMap((f) => readFileSync(join(d.home, f), "utf8").trim().split("\n").map((l) => JSON.parse(l)));
}

const LOST: [string, string, (wire: Wire) => Fault][] = [
  ["the connection is cut in the middle of the answer", "The connection dropped.", (w) => ({ after: SHOWN[w], then: "cut" })],
  ["the answer ends too early", "The connection dropped.", (w) => ({ after: SHOWN[w], then: "close" })],
  ["the provider is overloaded half-way", "The provider is overloaded or down.", (w) => ({ after: SHOWN[w], send: sent[w]("overloaded_error", 502), then: "close" })],
  ["the answer falls silent", "Nothing has come from the model for 15 minutes.", (w) => ({ after: SHOWN[w], then: "silence" })],
];
for (const wire of WIRES) {
  for (const [what, why, fault] of LOST) {
    test(`${what} (${wire}): it is asked for again and given once`, async () => {
      // Silence is given longer than elsewhere, because the stand-in runs on this machine and a local model may be slow.
      const r = await run(wire, (nth) => (nth === 2 ? fault(wire) : undefined), what.includes("silent") ? 1 : 5);
      expect(r.stderr).toContain(`~ ${why} Trying again in `);
      expect(r.stderr).toContain("The unfinished answer above is dropped and starts again.");
      expect(r.stdout.trim()).toBe(ANSWER);
      expect(r.code).toBe(0);
      // The same request again: the work so far is in it, and nothing of the lost answer.
      expect(d.model.requests.length).toBe(3);
      expect(d.model.requests[2]!.messages).toEqual(d.model.requests[1]!.messages);
      const retries = events().filter((e) => e.type === "retry");
      expect(retries).toHaveLength(1);
      expect(retries[0]).toMatchObject({ attempt: 1 });
      expect(retries[0]!.took_back).toBeGreaterThan(0);
    }, 30_000);
  }

  test(`lines that are not an answer, in the middle of one (${wire}): they are passed over or the answer is asked for again`, async () => {
    const r = await run(wire, (nth) => (nth === 2 ? { after: SHOWN[wire], send: ": keep-alive\r\n\r\nid: 7\nretry: 5\n\ndata:\n\n", then: "go on" } : undefined));
    expect([r.code, r.stdout.trim(), d.model.requests.length]).toEqual([0, ANSWER, 2]);
    d.close();
    const torn = await run(wire, (nth) => (nth === 2 ? { after: SHOWN[wire], send: 'data: {"type": "conte\n\n', then: "go on" } : undefined));
    expect([torn.code, torn.stdout.trim(), d.model.requests.length]).toEqual([0, ANSWER, 3]);
    expect(torn.stderr).toContain("~ The answer arrived damaged. Trying again in ");
  }, 30_000);

  test(`too many requests (${wire}): the time the provider asks for is waited out and said`, async () => {
    const began = Date.now();
    const r = await run(wire, (nth) => (nth === 2 ? { status: 429, headers: { "retry-after": "40" } } : undefined), 25);
    expect(r.stderr).toContain("~ The provider's rate limit is reached. Trying again in 40 seconds.");
    expect([r.code, r.stdout.trim()]).toEqual([0, ANSWER]);
    expect(Date.now() - began).toBeGreaterThanOrEqual(1000);
    d.close();
    // A wait longer than a run nobody watches keeps trying ends it at once, and says how long it would have been.
    const long = await run(wire, (nth) => (nth === 2 ? { status: 429, headers: { "retry-after": "86400" } } : undefined));
    expect(long.code).not.toBe(0);
    expect(long.stderr).toContain("The provider asks to wait 24 hours");
    expect(d.model.requests.length).toBe(2);
  }, 30_000);

  test(`an empty answer (${wire}) is not taken for the end of the work`, async () => {
    const r = await run(wire, (nth) => (nth === 1 ? "empty" : undefined));
    expect([r.code, r.stdout.trim()]).toEqual([0, ANSWER]);
    d.close();
    const always = await run(wire, () => "empty");
    expect(always.code).not.toBe(0);
    expect(always.stderr).toContain("The model sent an empty answer 4 times in a row");
    expect(d.model.requests.length).toBe(4);
  }, 30_000);

  test(`what waiting cannot fix (${wire}) ends at once and says what it was`, async () => {
    for (const [status, body] of [[401, "bad key"], [400, "no such setting"], [429, '{"error":{"code":"insufficient_quota","message":"You have no credit left"}}']] as const) {
      const r = await run(wire, () => ({ status, body }));
      expect(r.code).not.toBe(0);
      // A refused key is answered with how to save another one, and the rest in the provider's own words.
      expect(r.stderr).toMatch(status === 401 ? /bad key|rejected the API key/ : status === 429 ? /no credit left/ : /no such setting/);
      expect(r.stderr).not.toContain("Trying again");
      expect(d.model.requests.length).toBe(1);
      d.close();
    }
  }, 30_000);
}

test("a provider that is gone for a while and comes back: the task finishes; one that stays gone is given up on with a way forward", async () => {
  // Down for a dozen tries, which is several minutes in real use.
  const back = await run("lab", (nth) => (nth >= 2 && nth <= 12 ? "drop" : undefined), 2);
  expect([back.code, back.stdout.trim()]).toEqual([0, ANSWER]);
  // A long wait does not fill the screen.
  expect(back.stderr.split("Trying again in").length - 1).toBeLessThan(9);
  d.close();
  const gone = await run("lab", (nth) => (nth >= 2 ? { status: 503, body: "down for repairs" } : undefined), 1);
  expect(gone.code).not.toBe(0);
  expect(gone.stderr).toMatch(/down for repairs\. Tried \d+ times over \d+ (seconds|minutes)\./);
}, 30_000);

test("stop ends the wait for another try at once", async () => {
  d = desk();
  d.model.control.fault = () => ({ status: 503 });
  // A minute for every second, so a stop that waited for the next try would never end in time.
  const proc = d.spawn(["run", "--model", "lab/small", "--no-gate", "-p", "hello"], env(60_000));
  let log = "";
  const decoder = new TextDecoder();
  let asked = 0;
  for await (const chunk of proc.stderr) {
    log += decoder.decode(chunk, { stream: true });
    if (!asked && log.includes("Trying again in")) {
      asked = Date.now();
      proc.kill("SIGINT");
    }
  }
  await proc.exited;
  expect(asked).toBeGreaterThan(0);
  expect(Date.now() - asked).toBeLessThan(5_000);
  expect(d.model.requests.length).toBe(1);
}, 30_000);

for (const wire of WIRES) {
  test(`in the app (${wire}), the unfinished answer goes and the line says why, and stop ends the wait`, async () => {
    d = desk();
    d.file("a.txt", "hello\n");
    d.model.control.fault = (_request, nth) => (nth === 2 ? { after: SHOWN[wire], then: "cut" } : nth > 3 ? { status: 503 } : undefined);
    const a = app(d, ["chat", "--cwd", realpathSync.native(d.project), "--model", `${wire}/small`, "--sandbox", "off", "--no-gate"], env(40));
    await a.next("ready");
    await a.call("send", { text: task("Read it", [read, ANSWER]) });
    expect((await a.next("idle")).status).toBe("done");
    // What a screen holds after every piece of text: it grows, loses what was lost, and ends as the answer.
    const held = a.events.reduce<{ kind: string }[]>((shown, e) => (e.type === "delta" ? withDelta(shown, e) : shown), []);
    expect(held).toEqual([{ kind: "text", text: ANSWER }] as never);
    expect(a.events.some((e) => e.type === "activity" && /^The connection dropped\. Trying again in \d+ seconds?\.$/.test(e.text))).toBe(true);

    await a.call("send", { text: "and once more" });
    for (;;) if ((await a.next("activity")).text.startsWith("The provider is overloaded or down. Trying again in")) break;
    const stopped = Date.now();
    await a.call("stop");
    expect((await a.next("idle")).status).toBe("aborted");
    expect(Date.now() - stopped).toBeLessThan(5_000);
    await a.close();
  }, 40_000);
}

test("a file is never written from a change that arrived only half: the model is told and can send it again", async () => {
  d = desk();
  const event = (type: string, more: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`;
  // The answer looks finished, and the middle of the file it writes is missing.
  const send = [
    event("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: '{"path":"b.txt","content":"only ha' } }),
    event("content_block_stop", { index: 0 }),
    event("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 20 } }),
    event("message_stop", {}),
  ].join("");
  d.model.control.fault = (_request, nth) => (nth === 1 ? { after: 2, send, then: "close" } : undefined);
  const r = await d.keyser(["run", "--model", "claudelab/small", "--no-gate", "-p", task("Write it", [{ name: "write", input: { path: "b.txt", content: "all of it\n" } }, "Written."])], undefined, env(2));
  expect(r.code).toBe(0);
  expect(existsSync(join(d.project, "b.txt"))).toBe(false);
  expect(d.model.toolResults()[0]).toContain("not valid JSON");
}, 30_000);
