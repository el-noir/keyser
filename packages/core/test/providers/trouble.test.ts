// What each wire does when the other side misbehaves: every failure comes out as one kind of trouble, a complete answer
// is never thrown away, and half of one never passes for the whole.
import { afterEach, describe, expect, test } from "bun:test";
import { AnthropicProvider } from "../../src/providers/anthropic.ts";
import { connectionError, refusal, refusalIn, waitAsked } from "../../src/providers/errors.ts";
import { GoogleProvider, toGoogleContents } from "../../src/providers/google.ts";
import { eventReader, Watch } from "../../src/providers/http.ts";
import { OpenAiProvider, toOpenAiMessages } from "../../src/providers/openai.ts";
import { ResponsesProvider } from "../../src/providers/responses.ts";
import { toAnthropicMessages } from "../../src/providers/anthropic.ts";
import { ProviderError, type CompleteOptions, type Message, type ModelRequest, type Provider } from "../../src/types.ts";
import { data, event, profile } from "../helpers.ts";

const request: ModelRequest = { system: "S", tools: [], messages: [{ role: "user", text: "hi" }] };

/** What the server does once it has the request: sends these pieces, each on its own, and then ends, cuts or goes silent. */
interface Script { send: string[]; then?: "end" | "cut" | "silence"; status?: number; headers?: Record<string, string> }
let server: ReturnType<typeof Bun.serve> | undefined;
let open = 0;
afterEach(() => { server?.stop(true); server = undefined; });
function serve(...scripts: Script[]): string {
  let n = 0;
  server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    fetch(req) {
      if (req.method === "GET") return new Response("Not found", { status: 404 });
      const script = scripts[Math.min(n++, scripts.length - 1)]!;
      open++;
      req.signal.addEventListener("abort", () => open--);
      return new Response(new ReadableStream({
        async start(c) {
          for (const piece of script.send) {
            c.enqueue(new TextEncoder().encode(piece));
            await Bun.sleep(3);
          }
          if (script.then === "cut") c.error();
          else if (script.then !== "silence") c.close();
        },
      }), { status: script.status ?? 200, headers: { "content-type": "text/event-stream", ...script.headers } });
    },
  });
  return `http://127.0.0.1:${server.port}`;
}

const start = (usage = { input_tokens: 900, output_tokens: 1 }) => event("message_start", { message: { id: "m", type: "message", role: "assistant", model: "a-1", content: [], stop_reason: null, usage } });
const block = (index: number, content_block: unknown, ...deltas: unknown[]) => [event("content_block_start", { index, content_block }), ...deltas.map((delta) => event("content_block_delta", { index, delta })), event("content_block_stop", { index })];
const finish = (stop_reason: string) => [event("message_delta", { delta: { stop_reason }, usage: { output_tokens: 9 } }), event("message_stop", {})];

/** Each wire, with an answer that says "Hello there." and the first two pieces of text of it. */
const WIRES: { name: string; make: (url: string) => Provider; half: string[]; rest: string[]; error: (code: string, message: string) => string }[] = [
  {
    name: "openai",
    make: (baseUrl) => new OpenAiProvider("m", profile(), { baseUrl, secondMs: 1 }),
    half: [data({ choices: [{ delta: { content: "Hello " } }] })],
    rest: [data({ choices: [{ delta: { content: "there." } }] }), data({ choices: [{ delta: {}, finish_reason: "stop" }] }), "data: [DONE]\n\n"],
    error: (code, message) => data({ error: { code, message } }),
  },
  {
    name: "anthropic",
    make: (baseUrl) => new AnthropicProvider("m", profile({ wire: "anthropic" }), { baseUrl, apiKey: "k", secondMs: 1 }),
    half: [start(), event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }), event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Hello " } })],
    rest: [event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "there." } }), event("content_block_stop", { index: 0 }), ...finish("end_turn")],
    error: (type, message) => event("error", { error: { type, message } }),
  },
  {
    name: "google",
    make: (baseUrl) => new GoogleProvider("m", profile({ wire: "google" }), { baseUrl, secondMs: 1 }),
    half: [data({ candidates: [{ content: { parts: [{ text: "Hello " }] } }] })],
    rest: [data({ candidates: [{ content: { parts: [{ text: "there." }] }, finishReason: "STOP" }] })],
    error: (status, message) => data({ error: { code: 0, status, message } }),
  },
  {
    name: "responses",
    make: (baseUrl) => new ResponsesProvider("m", profile({ wire: "responses" }), { baseUrl, token: "t", secondMs: 1 }),
    half: [data({ type: "response.output_text.delta", delta: "Hello " })],
    rest: [data({ type: "response.output_text.delta", delta: "there." }), data({ type: "response.output_item.done", item: { type: "message", content: [{ type: "output_text", text: "Hello there." }] } }), data({ type: "response.completed", response: { output: [], usage: { input_tokens: 5, output_tokens: 5 } } })],
    error: (code, message) => data({ type: "error", code, message }),
  },
];
const failure = (p: Provider, opts: CompleteOptions = {}) => p.complete(request, opts).then(() => { throw new Error("it was taken for a good answer"); }, (e: unknown) => e as ProviderError);

for (const w of WIRES) {
  describe(`${w.name} wire`, () => {
    const answer = async (send: string[], then: Script["then"] = "end") => {
      let heard = "";
      const r = await w.make(serve({ send, then })).complete(request, { onText: (t) => (heard += t) });
      expect(heard).toBe("Hello there.");
      return r;
    };

    test("a connection that is cut, or closed in good order, in the middle of an answer is a dropped connection", async () => {
      expect(await failure(w.make(serve({ send: w.half, then: "cut" })))).toMatchObject({ trouble: "network", why: "The connection dropped." });
      expect(await failure(w.make(serve({ send: w.half })))).toMatchObject({ trouble: "network" });
      expect(await failure(w.make(serve({ send: [], then: "cut" })))).toMatchObject({ trouble: "network" });
      expect(await failure(w.make("http://127.0.0.1:1"))).toMatchObject({ trouble: "network", why: "There is no connection to 127.0.0.1:1." });
    });

    test("an error in the middle of an answer is told apart: overload passes, a bad request does not", async () => {
      const inStream = (code: string, message: string) => failure(w.make(serve({ send: [...w.half, w.error(code, message)] })));
      expect((await inStream(w.name === "google" ? "UNAVAILABLE" : "overloaded_error", "Overloaded")).trouble).toBe("busy");
      expect((await inStream(w.name === "google" ? "RESOURCE_EXHAUSTED" : "rate_limit_error", "Slow down")).trouble).toBe("limit");
      expect((await inStream(w.name === "google" ? "INTERNAL" : "server_error", "Something broke")).trouble).toBe("server");
      const bad = await inStream(w.name === "google" ? "INVALID_ARGUMENT" : "invalid_request_error", "No such field");
      expect(bad.trouble).toBeUndefined();
      expect(bad.message).toContain("No such field");
    });

    test("silence ends the request, and a complete answer is kept when only the end of the stream is missing", async () => {
      // A server on this machine is given 900 seconds of silence in the middle of an answer. A second lasts 1 ms here.
      const silent = await failure(w.make(serve({ send: w.half, then: "silence" })));
      expect(silent).toMatchObject({ trouble: "silent", why: "Nothing has come from the model for 15 minutes." });
      const whole = [...w.half, ...w.rest];
      await answer(whole, "silence");
      await answer(whole, "cut");
      // Without the very last event there is still nothing missing from the answer, where the reason to stop came before it.
      if (w.name === "openai" || w.name === "anthropic") for (const then of ["cut", "silence", "end"] as const) await answer(whole.slice(0, -1), then);
    });

    test("comments, keep-alives, event names, \\r\\n and a last line with no end are all fine; a damaged line is not", async () => {
      const whole = [...w.half, ...w.rest];
      const around = ["\uFEFF: hello\n\n", ...w.half, ": keep-alive\n\n", "data: keep-alive\n\n", "data:\n\n", "event: ping\n\n", "id: 7\nretry: 10\n\n", "data: null\n\n", ...w.rest];
      await answer(around);
      await answer([whole.join("").replace(/\n/g, "\r\n")]);
      await answer([...whole.join("").trimEnd()]);
      await answer([whole.join("").replace(/\n\n/g, "\n")]);
      const damaged = await failure(w.make(serve({ send: [...w.half, 'data: {"choices": [{"del\n\n', ...w.rest] })));
      expect(damaged).toMatchObject({ trouble: "damaged", why: "The answer arrived damaged." });
    });

    test("an HTTP error says what it is, and how long to wait", async () => {
      const at = (status: number, headers: Record<string, string> = {}, body = "sorry") => failure(w.make(serve({ status, headers, send: [body] })));
      expect(await at(429, { "retry-after": "7" })).toMatchObject({ trouble: "limit", status: 429, waitMs: 7000 });
      for (const status of [502, 503, 504, 529, 408]) expect((await at(status)).trouble).toBe("busy");
      expect((await at(500)).trouble).toBe("server");
      for (const status of [400, 401, 402, 403, 404, 413, 422]) expect((await at(status)).trouble).toBeUndefined();
      expect((await at(429, {}, '{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}')).trouble).toBeUndefined();
    });

    test("a web page or an error in the place of a stream is named for what it is", async () => {
      expect(await failure(w.make(serve({ send: ["<!doctype html><html><body>Welcome to Hotel Wi-Fi</body></html>"] })))).toMatchObject({ trouble: "certificate" });
      expect(await failure(w.make(serve({ send: ['{"error":{"code":"503","message":"no healthy upstream"}}'] })))).toMatchObject({ trouble: "busy" });
    });

    test("stop ends it at once, and nothing is left open or listening", async () => {
      const stop = new AbortController();
      let listeners = 0;
      const { addEventListener, removeEventListener } = stop.signal;
      stop.signal.addEventListener = ((...a: Parameters<typeof addEventListener>) => { listeners++; addEventListener.apply(stop.signal, a); }) as typeof addEventListener;
      stop.signal.removeEventListener = ((...a: Parameters<typeof removeEventListener>) => { listeners--; removeEventListener.apply(stop.signal, a); }) as typeof removeEventListener;
      const url = serve({ send: [...w.half, ...w.rest] });
      for (let i = 0; i < 20; i++) await w.make(url).complete(request, { signal: stop.signal });
      expect(listeners).toBe(0);
      const before = open;
      const waiting = failure(w.make(serve({ send: w.half, then: "silence" })), { signal: stop.signal, onText: () => setTimeout(() => stop.abort(new Error("stopped by hand")), 5) });
      const began = performance.now();
      expect((await waiting).message).toBe("stopped by hand");
      expect(performance.now() - began).toBeLessThan(1000);
      for (let i = 0; i < 100 && open > before; i++) await Bun.sleep(10);
      expect(open).toBeLessThanOrEqual(before);
    });
  });
}

describe("answers that come out strange", () => {
  test("anthropic: a tool call with broken or cut JSON reaches the tools as broken, never as half a call", async () => {
    const call = (...json: string[]) => [start(), ...block(0, { type: "tool_use", id: "t1", name: "write", input: {} }, ...json.map((partial_json) => ({ type: "input_json_delta", partial_json }))), ...finish("tool_use")];
    for (const beta of [false, true]) {
      const make = (send: string[]) => new AnthropicProvider("m", profile({ wire: "anthropic", ...(beta ? { anthropic: { fallbacks: "default" } } : {}) }), { baseUrl: serve({ send }), apiKey: "k" }).complete(request, {});
      expect((await make(call('{"path":"a.txt",', ' "content": nope}'))).message.toolCalls[0]!.input).toEqual({ __invalid_json: '{"path":"a.txt", "content": nope}' });
      expect((await make(call('{"path":"a.txt","content":"half of it'))).message.toolCalls[0]!.input).toEqual({ __invalid_json: '{"path":"a.txt","content":"half of it' });
      expect((await make(call())).message.toolCalls[0]!.input).toEqual({});
    }
  });

  test("anthropic: what a lost answer used is known, and an answer another model takes over is put together from its parts", async () => {
    const lost = await failure(new AnthropicProvider("m", profile(), { baseUrl: serve({ send: [start({ input_tokens: 700, output_tokens: 3 })], then: "cut" }), apiKey: "k" }));
    expect(lost.usage).toEqual({ input: 700, output: 3, cacheRead: 0, cacheWrite: 0 });
    const r = await new AnthropicProvider("m", profile(), { baseUrl: serve({ send: [
      start(),
      event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }), event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "I ca" } }), event("content_block_stop", { index: 0, incomplete: true }),
      ...block(0, { type: "fallback", from: { model: "a-1" }, to: { model: "a-2" } }),
      ...block(1, { type: "text", text: "" }, { type: "text_delta", text: "Sure." }),
      ...block(2, { type: "text", text: "" }),
      ...finish("end_turn"),
    ] }), apiKey: "k" }).complete(request, {});
    expect(r).toMatchObject({ model: "a-2", message: { text: "Sure.", raw: { content: [{ type: "fallback" }, { type: "text", text: "Sure." }] } } });
  });

  test("anthropic: a sign-in renewed by another program is used at the next try; one that is refused for good is not tried again", async () => {
    const tokens = ["old", "new", "new", "new"];
    const url = serve({ status: 401, send: ["{}"] });
    const p = new AnthropicProvider("m", profile(), { baseUrl: url, token: async () => tokens.shift()! });
    expect(await failure(p)).toMatchObject({ trouble: "busy", why: "The sign-in was renewed meanwhile." });
    const gone = await failure(p);
    expect(gone.trouble).toBeUndefined();
    expect(gone.message).toBe("Anthropic rejected the sign-in. Sign in again.");
    const out = await failure(new AnthropicProvider("m", profile(), { baseUrl: url, token: async () => { throw new Error("Not signed in to Claude. Run `keyser login claude`."); } }));
    expect(out.message).toBe("Not signed in to Claude. Run `keyser login claude`.");
    expect(out.trouble).toBeUndefined();
    expect((await failure(new AnthropicProvider("m", profile(), { baseUrl: url, token: async () => { throw new Error("Could not refresh the Claude sign-in (HTTP 503)."); } }))).trouble).toBe("busy");
  });

  test("openai: reasons to stop that mean the answer broke off, and a stream that ends with no reason", async () => {
    const say = (finish_reason: string) => new OpenAiProvider("m", profile(), { baseUrl: serve({ send: [data({ choices: [{ delta: { content: "Hel" }, finish_reason }] })] }) });
    for (const reason of ["error", "network_error", "insufficient_system_resource", "abort"]) expect((await failure(say(reason))).trouble).toBe("busy");
    expect((await say("stop").complete(request, {})).stop).toBe("end");
    const r = await new OpenAiProvider("m", profile(), { baseUrl: serve({ send: [data({ choices: [{ delta: { content: "All of it." } }] }), "data: [DONE]\n\n"] }) }).complete(request, {});
    expect(r).toMatchObject({ stop: "end", message: { text: "All of it." } });
  });

  test("openai: calls are told apart where the server numbers them badly or not at all, and every call gets an id of its own", async () => {
    const call = (over: Record<string, unknown>, name?: string, args?: string) => data({ choices: [{ delta: { tool_calls: [{ ...over, function: { ...(name ? { name } : {}), ...(args ? { arguments: args } : {}) } }] } }] });
    const run = async (...send: string[]) => (await new OpenAiProvider("m", profile(), { baseUrl: serve({ send: [...send, data({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })] }) }).complete(request, {})).message.toolCalls;
    // Every call at place 0, as one provider does for calls made together.
    expect(await run(call({ index: 0, id: "a" }, "read", '{"path":"1"}'), call({ index: 0, id: "b" }, "read", '{"path":"2"}'))).toEqual([{ id: "a", name: "read", input: { path: "1" } }, { id: "b", name: "read", input: { path: "2" } }]);
    // No place at all, and the name repeated with every piece.
    expect(await run(call({ id: "a" }, "read", '{"pa'), call({ id: "a" }, "read", 'th":"1"}'), call({ id: "b" }, "bash", "{}"))).toEqual([{ id: "a", name: "read", input: { path: "1" } }, { id: "b", name: "bash", input: {} }]);
    const same = await run(call({ index: 0, id: "x" }, "read", "{}"), call({ index: 1, id: "x" }, "bash", "{}"));
    expect(new Set(same.map((c) => c.id)).size).toBe(2);
  });

  test("token counts that make no sense do not spoil the totals", async () => {
    const r = await new OpenAiProvider("m", profile(), { baseUrl: serve({ send: [data({ choices: [{ delta: { content: "x" }, finish_reason: "stop" }] }), data({ choices: [], usage: { prompt_tokens: 5, completion_tokens: null, prompt_tokens_details: { cached_tokens: 9 } } })] }) }).complete(request, {});
    expect(r.usage).toEqual({ input: 0, output: 0, cacheRead: 9, cacheWrite: 0 });
  });

  test("google: a tool call the model could not put together is a stumble, not the end", async () => {
    const e = await failure(new GoogleProvider("m", profile(), { baseUrl: serve({ send: [data({ candidates: [{ finishReason: "MALFORMED_FUNCTION_CALL" }] })] }) }));
    expect(e).toMatchObject({ trouble: "damaged", why: "The model stumbled over its own answer." });
  });

  test("a turn with nothing in it, as an older session may hold, is not sent back to a provider that would refuse it", () => {
    const history: Message[] = [{ role: "user", text: "a" }, { role: "assistant", text: "", toolCalls: [] }, { role: "user", text: "b" }];
    expect(toAnthropicMessages(history)).toEqual([{ role: "user", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }]);
    expect(toGoogleContents(history)).toEqual([{ role: "user", parts: [{ text: "a" }, { text: "b" }] }]);
    expect(toOpenAiMessages("S", history)[2]).toEqual({ role: "assistant", content: "" });
  });
});

describe("the reader", () => {
  const read = (...pieces: string[]) => {
    const out: unknown[] = [];
    const r = eventReader((o) => out.push(o));
    for (const p of pieces) r.push(p);
    r.end();
    return out;
  };
  test("one object may be spread over several data lines, or over any pieces", () => {
    expect(read('data: {"a":\ndata: 1}\n\n')).toEqual([{ a: 1 }]);
    expect(read(...'data: {"a": "é\\n"}\r\n\r\ndata: {"b":2}\r\r'.split(""))).toEqual([{ a: "é\n" }, { b: 2 }]);
    expect(read('data: {"a":1}\ndata: {"b":2}\ndata: {"c":3}')).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
    expect(read('{"error": {"message": "no"}}\n')).toEqual([{ error: { message: "no" } }]);
    expect(() => read('data: {"a":')).toThrow("could not be read");
  });
});

test("how long to wait is read from wherever the provider says it", () => {
  const h = (name: string, value: string) => new Headers({ [name]: value });
  expect(waitAsked(h("retry-after", "30"))).toBe(30_000);
  expect(waitAsked(h("retry-after-ms", "1500"))).toBe(1500);
  const date = waitAsked(h("retry-after", new Date(Date.now() + 90_000).toUTCString()))!;
  expect(date).toBeGreaterThan(85_000);
  expect(date).toBeLessThanOrEqual(90_000);
  for (const nonsense of ["-5", "0", "soon", "", new Date(Date.now() - 60_000).toUTCString()]) expect(waitAsked(h("retry-after", nonsense))).toBeUndefined();
  expect(waitAsked(undefined, '{"error":{"details":[{"retryDelay":"34s"}]}}')).toBe(34_000);
  expect(waitAsked(undefined, "Limit 30000. Please try again in 1.898s. Visit")).toBe(1898);
  expect(waitAsked(undefined, "Please try again in 6m0s.")).toBe(360_000);
  expect(waitAsked(undefined, "Please try again in 250ms.")).toBe(250);
  expect(waitAsked(undefined, "Please try again in 1h2m3s.")).toBe(3_723_000);
  expect(waitAsked(undefined, "try again later")).toBeUndefined();
});

test("a refusal is judged by its status, or by its own word where it has none", () => {
  const kind = (error: unknown) => refusalIn(error, "x").trouble;
  expect(kind({ code: 502, message: "Provider returned error" })).toBe("busy");
  expect(kind({ code: "429", message: "slow" })).toBe("limit");
  expect(kind({ code: 503, status: "UNAVAILABLE", message: "try later" })).toBe("busy");
  expect(kind({ type: "server_error", code: null, message: "?" })).toBe("server");
  expect(kind({ type: "invalid_request_error", code: "context_length_exceeded", message: "too long" })).toBeUndefined();
  expect(kind("it broke")).toBe("server");
  // One provider names the bill in every rate limit. Only its being unpaid is final.
  expect(kind({ code: 429, message: "You exceeded your current quota, please check your plan and billing details." })).toBe("limit");
  expect(refusal("x", { status: 400, text: "Your credit balance is too low" }).trouble).toBeUndefined();
  expect(refusal("x", { status: 429, text: "Insufficient balance" }).trouble).toBeUndefined();
});

test("only what is about the connection counts as the connection", () => {
  const error = (message: string, code?: string) => Object.assign(new Error(message), code ? { code } : {});
  const kind = (e: Error) => (connectionError(e, "h") as ProviderError).trouble;
  for (const code of ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "ERR_PROXY_TUNNEL", "HTTP2StreamReset"]) expect(kind(error("x", code))).toBe("network");
  for (const code of ["CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]) expect(kind(error("x", code))).toBe("certificate");
  for (const e of [error("fetch() URL is invalid", "ERR_INVALID_URL"), error("no such file", "ENOENT"), error("Private mode: this request was not sent."), error("Not signed in to ChatGPT.")]) expect(connectionError(e, "h")).toBe(e);
});

describe("the watch on silence", () => {
  const ends = (host: string, slack = 1, addresses?: () => string[]) => {
    let why: ProviderError | undefined;
    const watch = new Watch((e) => (why ??= e), host, slack, 5, addresses ?? (() => ["192.0.2.7"]));
    return { watch, after: async (ms: number) => (await Bun.sleep(ms), why), stop: () => watch.end() };
  };

  test("a local model may take long over a prompt, and one that was slow once gets twice the time", async () => {
    // Seconds last 5 ms: 120 of them is 0.6 s, 600 is 3 s.
    const far = ends("api.example.com");
    far.watch.phase = "writing";
    const near = ends("localhost");
    near.watch.phase = "writing";
    const patient = ends("api.example.com", 2);
    patient.watch.phase = "writing";
    const thinking = ends("api.example.com");
    expect(await far.after(900)).toMatchObject({ trouble: "silent", why: "Nothing has come from the model for 2 minutes." });
    for (const other of [near, patient, thinking]) expect(await other.after(0)).toBeUndefined();
    for (const w of [far, near, patient, thinking]) w.stop();
  });

  test("after the computer slept or changed networks, a silent connection is given up soon, and one that speaks is kept", async () => {
    let addresses = ["192.0.2.7"];
    const moved = ends("api.example.com", 1, () => addresses);
    const spoke = ends("api.example.com", 1, () => addresses);
    await Bun.sleep(20);
    addresses = ["198.51.100.4"];
    await Bun.sleep(30);
    spoke.watch.heard();
    expect(await moved.after(300)).toMatchObject({ trouble: "network" });
    expect(await spoke.after(0)).toBeUndefined();
    moved.stop();
    spoke.stop();
    const slept = ends("api.example.com");
    const local = ends("127.0.0.1");
    await Bun.sleep(20);
    // Nothing runs while a computer sleeps.
    Bun.sleepSync(1100);
    expect(await slept.after(300)).toMatchObject({ trouble: "network" });
    expect(await local.after(0)).toBeUndefined();
    slept.stop();
    local.stop();
  });
});
