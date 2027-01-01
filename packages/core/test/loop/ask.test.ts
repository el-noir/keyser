// Asking again when an answer is lost: what is waited for, what is not, and what a run looks like that went through it.
import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Agent, type AgentOptions } from "../../src/loop/agent.ts";
import { askModel, span, type Patience, type Retry } from "../../src/loop/ask.ts";
import { trouble } from "../../src/providers/errors.ts";
import { toolsFor } from "../../src/tools/index.ts";
import { FileTrace } from "../../src/trace.ts";
import { ProviderError, type CompleteOptions, type ModelRequest, type ModelResponse, type Provider } from "../../src/types.ts";
import { profile, tmp } from "../helpers.ts";

// One second of waiting lasts two milliseconds here.
const before = process.env.KEYSER_BACKOFF_MS;
beforeAll(() => { process.env.KEYSER_BACKOFF_MS = "2"; });
afterAll(() => { if (before === undefined) delete process.env.KEYSER_BACKOFF_MS; else process.env.KEYSER_BACKOFF_MS = before; });
afterEach(() => { setSystemTime(); });

type Act = (opts: CompleteOptions, req: ModelRequest) => Promise<string | ModelResponse> | string | ModelResponse;
const answer = (text: string, over: Partial<ModelResponse> = {}): ModelResponse => ({ message: { role: "assistant", text, toolCalls: [] }, stop: "end", usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 }, model: "m", ...over });
const call = (command: string): ModelResponse => answer("", { stop: "tool_use", message: { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "bash", input: { command } }] } });
/** A provider that does one thing after the other, and the last one from then on. */
function provider(...acts: Act[]) {
  const asked: { req: ModelRequest; opts: CompleteOptions }[] = [];
  const p: Provider = {
    async complete(req, opts) {
      asked.push({ req: structuredClone(req), opts });
      const r = await acts[Math.min(asked.length, acts.length) - 1]!(opts, req);
      return typeof r === "string" ? answer(r) : r;
    },
  };
  return Object.assign(p, { asked });
}
const lose = (kind: Parameters<typeof trouble>[0], more: { waitMs?: number } = {}, text = ""): Act => (opts) => {
  if (text) opts.onText?.(text);
  throw trouble(kind, `it was ${kind}`, more);
};
const request: ModelRequest = { system: "S", tools: [], messages: [{ role: "user", text: "hi" }] };
async function asking(p: Provider, patience: Patience = {}, opts: CompleteOptions = {}) {
  const retries: Retry[] = [];
  const result = await askModel(p, request, opts, { worked: true, ...patience, onRetry: (r) => retries.push(r) }).catch((e: unknown) => e as ProviderError);
  return { result, retries };
}

describe("asking again", () => {
  test("a lost answer is asked for again with longer and longer waits, on a new connection, and its words are counted to be taken back", async () => {
    let late: ((text: string) => void) | undefined;
    const p = provider((opts) => { late = opts.onText; return (lose("network", {}, "Half an ans") as Act)(opts, request); }, lose("busy"), lose("silent"), () => { late!("words of the dead"); return "whole"; });
    let heard = "";
    const { result, retries } = await asking(p, {}, { onText: (t) => (heard += t) });
    expect((result as ModelResponse).message.text).toBe("whole");
    // What still came from the answer that was given up was not shown.
    expect(heard).toBe("Half an ans");
    expect(retries.map((r) => r.takeBack)).toEqual([11, 0, 0]);
    expect(retries.map((r) => r.attempt)).toEqual([1, 2, 3]);
    expect(retries.map((r) => Math.floor(r.waitMs / 2))).toEqual([1, 2, 4]);
    expect(retries[1]!.line).toMatch(/^The provider is overloaded or down\. Trying again in 2 seconds\.$/);
    expect(p.asked.map((a) => [a.opts.fresh ?? false, a.opts.slack ?? 1])).toEqual([[false, 1], [true, 1], [true, 1], [true, 2]]);
    expect(p.asked.every((a) => JSON.stringify(a.req) === JSON.stringify(request))).toBe(true);
  });

  test("what never gets better ends at once: a bad key, a request that is too long, an error of the program's own", async () => {
    for (const e of [new ProviderError("HTTP 401", { status: 401 }), trouble("server", "prompt is too long: 9 tokens"), new TypeError("undefined is not a function")]) {
      const p = provider(() => { throw e; });
      const { result, retries } = await asking(p);
      expect(result as unknown).toBe(e);
      expect(retries).toEqual([]);
    }
  });

  test("it gives up in the end, sooner where nothing ever worked, and says what it did", async () => {
    const gone = await asking(provider(lose("network")), { worked: false });
    expect(gone.retries.length).toBeGreaterThanOrEqual(4);
    expect(gone.retries.length).toBeLessThanOrEqual(6);
    expect((gone.result as ProviderError).message).toMatch(/^it was network\. Tried \d+ times over \d+ seconds\. Check the internet connection, and the provider's address if you set one yourself\.$/);
    const here = await asking(provider(() => { throw trouble("network", "No connection to 127.0.0.1:11434 (ECONNREFUSED)"); }), { worked: false });
    expect((here.result as ProviderError).message).toContain("That address is on this computer: start the program that runs the model, such as Ollama or LM Studio.");
    // With work to lose it holds out for the whole quarter of an hour.
    const later = await asking(provider(lose("network")), { seconds: 900 });
    expect(later.retries.length).toBeGreaterThan(12);
    expect((later.result as ProviderError).message).toContain("minutes");
    // A certificate that is not the provider's: a wrong address, unless the provider answered a moment ago.
    expect((await asking(provider(lose("certificate")), { worked: false })).retries).toEqual([]);
    expect((await asking(provider(lose("certificate"), () => "ok"))).retries).toHaveLength(1);
  });

  test("an answer that is cut off every time is not paid for without end", async () => {
    const { result, retries } = await asking(provider(lose("network", {}, "Once upon a")), { seconds: 1e9 });
    expect(retries).toHaveLength(7);
    expect((result as ProviderError).message).toContain("Tried 8 times");
    expect((result as ProviderError).message).toContain("A proxy or VPN");
  });

  test("a rate limit is waited for as told, and one that lasts longer than the run waits ends it with the time", async () => {
    const told = await asking(provider(lose("limit", { waitMs: 45_000 }), () => "ok"));
    expect(told.retries[0]).toMatchObject({ waitMs: 90, line: "The provider's rate limit is reached. Trying again in 45 seconds." });
    const day = await asking(provider(lose("limit", { waitMs: 86_400_000 })));
    expect(day.retries).toEqual([]);
    expect((day.result as ProviderError).message).toBe("it was limit. The provider asks to wait 24 hours, which is longer than this run waits. Start again after that.");
  });

  test("stop ends a wait at once, and a provider that does not listen as well", async () => {
    for (const act of [lose("limit", { waitMs: 800_000 }), () => new Promise<string>(() => {})]) {
      const stop = new AbortController();
      setTimeout(() => stop.abort(new Error("stopped by hand")), 20);
      const began = performance.now();
      const { result } = await asking(provider(act), {}, { signal: stop.signal });
      expect((result as Error).message).toBe("stopped by hand");
      expect(performance.now() - began).toBeLessThan(500);
    }
  });

  test("a wait the computer slept through is over when it wakes", async () => {
    process.env.KEYSER_BACKOFF_MS = "1000";
    try {
      setTimeout(() => setSystemTime(new Date(Date.now() + 700_000)), 50);
      const began = performance.now();
      const { result } = await asking(provider(lose("limit", { waitMs: 600_000 }), () => "ok"));
      expect((result as ModelResponse).message.text).toBe("ok");
      expect(performance.now() - began).toBeLessThan(3000);
    } finally {
      process.env.KEYSER_BACKOFF_MS = "2";
    }
  });

  test("times are said the way people say them", () => {
    expect([200, 1000, 4400, 119_000, 120_000, 3_600_000, 7_200_000].map(span)).toEqual(["1 second", "1 second", "4 seconds", "119 seconds", "2 minutes", "60 minutes", "2 hours"]);
  });
});

describe("a run that goes through it", () => {
  function make(p: Provider, over: Partial<AgentOptions> = {}) {
    const cwd = tmp();
    const dir = join(cwd, ".trace");
    const retries: Retry[] = [];
    let shown = "";
    const agent = new Agent({
      provider: p, profile: profile(), model: "m", system: "S", tools: toolsFor(profile()), cwd, spillDir: join(dir, "out"), trace: new FileTrace(dir),
      onText: (t) => (shown += t),
      onRetry: (r) => { retries.push(r); shown = shown.slice(0, shown.length - r.takeBack); },
      ...over,
    });
    return { agent, retries, shown: () => shown, events: (type: string) => readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>).filter((e) => e.type === type) };
  }
  const say = (text: string, lost?: ProviderError): Act => (opts) => {
    opts.onText?.(text);
    if (lost) throw lost;
    return text;
  };

  test("the work carries on, nothing is shown twice, what was lost is paid for, and each retry is in the trace", async () => {
    const bill = trouble("network", "the line went dead");
    bill.usage = { input: 50, output: 5, cacheRead: 0, cacheWrite: 0 };
    const t = make(provider(() => call("echo one"), say("The first h", bill), say("The whole answer.")));
    const result = await t.agent.run("go");
    expect(result).toMatchObject({ status: "done", text: "The whole answer.", summary: { turns: 2, input_tokens: 250, output_tokens: 25 } });
    expect(t.shown()).toBe("The whole answer.");
    expect(t.agent.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(t.events("retry")).toEqual([expect.objectContaining({ trouble: "network", attempt: 1, took_back: 11, error: "the line went dead" })]);
  });

  test("stop during the wait ends the run as stopped, without the words that were taken back", async () => {
    const stop = new AbortController();
    const t = make(provider(say("Half", trouble("limit", "slow down", { waitMs: 800_000 }))), { onRetry: () => setTimeout(() => stop.abort(new Error("stop")), 5) });
    expect((await t.agent.run("go", stop.signal)).status).toBe("aborted");
    expect(t.agent.messages).toHaveLength(1);
  });

  test("when it does give up, what was written of the last answer is kept for whoever carries on", async () => {
    const t = make(provider(say("I have found that the cause", new ProviderError("HTTP 402 no credit", { status: 402 }))));
    expect(await t.agent.run("go")).toMatchObject({ status: "error", error: "HTTP 402 no credit" });
    expect(t.agent.messages.at(-1)).toMatchObject({ role: "assistant", text: "I have found that the cause" });
  });

  test("an empty answer is not done: the model is told and asked again, and the empty turn is not kept", async () => {
    const p = provider(() => call("echo one"), () => "  ", () => "Now it is done.");
    const t = make(p);
    expect(await t.agent.run("go")).toMatchObject({ status: "done", text: "Now it is done." });
    expect(t.agent.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "user", "assistant"]);
    expect((p.asked[2]!.req.messages.at(-1) as { text: string }).text).toContain("Your last reply was empty");
    expect(t.retries.map((r) => r.line)).toEqual(["The model sent an empty answer. Asking it again."]);
    // A few empty ones in a row are got over. More of them end the task, and nobody is told that it is done.
    const slow = make(provider(() => call("echo one"), () => "", () => "", () => "", () => "There."));
    expect(await slow.agent.run("go")).toMatchObject({ status: "done", text: "There." });
    expect(slow.agent.messages.filter((m) => m.role === "user")).toHaveLength(2);
    const silent = provider(() => call("echo one"), () => "");
    expect(await make(silent).agent.run("go")).toMatchObject({ status: "error", error: expect.stringContaining("4 times in a row") });
    expect(silent.asked).toHaveLength(5);
  });

  test("the summary that makes room goes through the same: it survives a drop, and asks for less when it is itself too long", async () => {
    const notes = "1. The user asked for a great many things, all of which are written down here in full.";
    const sizes: number[] = [];
    const isSummary = (req: ModelRequest) => req.tools.length === 0;
    let dropped = false;
    let full = true;
    const p = provider((_opts, req) => {
      if (isSummary(req)) {
        if (!dropped) throw (dropped = true, trouble("network", "gone"));
        const size = (req.messages[0] as { text: string }).text.length;
        sizes.push(size);
        if (size > 25_000) throw new ProviderError("HTTP 400: the request exceeds the available context size", { status: 400 });
        full = false;
        return notes;
      }
      if (full && req.messages.length > 1) throw new ProviderError("HTTP 400: the request exceeds the available context size", { status: 400 });
      return full ? call("echo one") : "Carried on.";
    });
    const t = make(p);
    for (let i = 0; i < 20; i++) t.agent.messages.push({ role: "user", text: `${i} `.repeat(3000) }, { role: "assistant", text: "ok", toolCalls: [] });
    const result = await t.agent.run("go");
    expect(result).toMatchObject({ status: "done", text: "Carried on." });
    expect(sizes.length).toBeGreaterThan(1);
    expect(sizes.at(-1)).toBeLessThan(25_000);
    expect(t.agent.messages[0]).toMatchObject({ role: "user", text: expect.stringContaining("a great many things") });
  });

  test("a provider that pauses without end is stopped", async () => {
    const p = provider(() => answer("", { stop: "pause" }));
    expect(await make(p, { maxTurns: Infinity }).agent.run("go")).toMatchObject({ status: "error", error: expect.stringContaining("paused the answer") });
  });

  test("thousands of calls leave nothing listening to the stop button", async () => {
    const stop = new AbortController();
    let listening = 0;
    const { addEventListener, removeEventListener } = stop.signal;
    stop.signal.addEventListener = ((...a: Parameters<typeof addEventListener>) => { listening++; addEventListener.apply(stop.signal, a); }) as typeof addEventListener;
    stop.signal.removeEventListener = ((...a: Parameters<typeof removeEventListener>) => { listening--; removeEventListener.apply(stop.signal, a); }) as typeof removeEventListener;
    for (let i = 0; i < 2000; i++) await askModel(provider(...(i % 100 ? [] : [lose("network")]), () => "ok"), request, { signal: stop.signal });
    expect(listening).toBe(0);
  });
});
