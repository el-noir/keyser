import { afterEach, describe, expect, test } from "bun:test";
import { loadBuiltinProfiles, resolveProfile } from "../../src/model/profile.ts";
import { AnthropicProvider } from "../../src/providers/anthropic.ts";
import { GoogleProvider } from "../../src/providers/google.ts";
import { argsToSend, parseArgs } from "../../src/providers/parts.ts";
import { OpenAiProvider } from "../../src/providers/openai.ts";
import { ALL_TOOLS } from "../../src/tools/index.ts";
import type { Message, ModelRequest } from "../../src/types.ts";
import { data, event, profile, sseServer } from "../helpers.ts";

const tools = [ALL_TOOLS.read!.spec, ALL_TOOLS.bash!.spec];
const request = (messages: Message[]): ModelRequest => ({ system: "SYS", tools, messages });
let server: ReturnType<typeof sseServer> | undefined;
afterEach(() => { server?.stop(); server = undefined; });

describe("openai wire", () => {
  const turn1 = [
    data({ model: "m-1", choices: [{ delta: { role: "assistant", content: "Let me " } }] }),
    data({ choices: [{ delta: { content: "look." } }] }),
    data({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_a", function: { name: "read", arguments: '{"pa' } }] } }] }),
    data({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.txt"}' } }, { index: 1, id: "call_b", function: { name: "bash", arguments: "" } }] } }] }),
    data({ choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: '{"command":"ls"}' } }] } }] }),
    data({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
    data({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 100 } } }),
    "data: [DONE]\n\n",
  ];

  test("assembles streamed text, tool calls and usage, then replays the turn", async () => {
    server = sseServer([turn1, [data({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })]]);
    const p = new OpenAiProvider("m", profile({ effort: "low" }), { baseUrl: server.url + "/v1", apiKey: "k" });
    let streamed = "";
    const history: Message[] = [{ role: "user", text: "hi" }];
    const r = await p.complete(request(history), { onText: (d) => (streamed += d) });
    expect(streamed).toBe("Let me look.");
    expect(r.stop).toBe("tool_use");
    expect(r.model).toBe("m-1");
    expect(r.message.toolCalls).toEqual([{ id: "call_a", name: "read", input: { path: "a.txt" } }, { id: "call_b", name: "bash", input: { command: "ls" } }]);
    expect(r.usage).toEqual({ input: 20, output: 30, cacheRead: 100, cacheWrite: 0 });

    const body = server.bodies[0]!;
    expect(server.paths[0]).toBe("/v1/chat/completions");
    expect(server.headers[0]!.get("authorization")).toBe("Bearer k");
    expect(body).toMatchObject({ model: "m", stream: true, max_tokens: 1000, reasoning_effort: "low", stream_options: { include_usage: true } });
    expect((body.messages as unknown[])[0]).toEqual({ role: "system", content: "SYS" });
    expect((body.tools as { function: { name: string } }[]).map((t) => t.function.name)).toEqual(["read", "bash"]);

    history.push(r.message, { role: "tool", results: [{ id: "call_a", name: "read", output: "A", isError: false }, { id: "call_b", name: "bash", output: "boom", isError: true }] });
    const r2 = await p.complete(request(history), {});
    expect(r2.stop).toBe("end");
    const sent = server.bodies[1]!.messages as Record<string, unknown>[];
    expect(sent.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "tool"]);
    expect((sent[2]!.tool_calls as { id: string; function: { arguments: string } }[])[0]).toMatchObject({ id: "call_a", function: { arguments: '{"path":"a.txt"}' } });
    expect(sent[4]).toEqual({ role: "tool", tool_call_id: "call_b", content: "ERROR: boom" });
  });

  test("bad tool JSON and a length stop are surfaced, not hidden", async () => {
    server = sseServer([[
      data({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "read", arguments: '{"path": "a' } }] } }] }),
      data({ choices: [{ delta: {}, finish_reason: "length" }] }),
    ]]);
    const r = await new OpenAiProvider("m", profile(), { baseUrl: server.url }).complete(request([{ role: "user", text: "hi" }]), {});
    expect(r.stop).toBe("max_tokens");
    expect(r.message.toolCalls[0]!.input).toEqual({ __invalid_json: '{"path": "a' });
    // Strict servers refuse a conversation that holds it, so it does not go back to them.
    expect((r.message.raw!.content as { tool_calls: { function: { arguments: string } }[] }).tool_calls[0]!.function.arguments).toBe("{}");
  });

  test("what a model thought before a tool call goes back to it, and to no other model", async () => {
    const look: Message = { role: "tool", results: [{ id: "c", name: "read", output: "x", isError: false }] };
    const calls = (delta: Record<string, unknown>[]) => [...delta.map((d) => data({ choices: [{ delta: d }] })), data({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "read", arguments: '{"path":"a"}' } }] }, finish_reason: "tool_calls" }] })];
    for (const [deltas, back] of [
      [[{ reasoning_content: "First " }, { reasoning_content: "a." }], { reasoning_content: "First a." }],
      [[{ reasoning: "First " }, { reasoning: "a." }], { reasoning: "First a." }],
      [
        [{ reasoning: "Fi", reasoning_details: [{ type: "reasoning.text", index: 0, text: "Fi", signature: null }] }, { reasoning: "rst", reasoning_details: [{ type: "reasoning.text", index: 0, text: "rst", signature: "S" }] }, { reasoning_details: [{ type: "reasoning.encrypted", index: 1, data: "E" }] }],
        { reasoning_details: [{ type: "reasoning.text", index: 0, text: "First", signature: "S" }, { type: "reasoning.encrypted", index: 1, data: "E" }] },
      ],
    ] as const) {
      const ok = [data({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })];
      server = sseServer([calls(deltas as unknown as Record<string, unknown>[]), ok, ok]);
      const p = new OpenAiProvider("m", profile(), { baseUrl: server.url });
      const first = await p.complete(request([{ role: "user", text: "hi" }]), {});
      const history = [{ role: "user", text: "hi" } as const, first.message, look];
      await p.complete(request(history), {});
      const sent = (n: number) => (server!.bodies[n]!.messages as Record<string, unknown>[])[2]!;
      expect(sent(1)).toEqual({ role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "read", arguments: '{"path":"a"}' } }], ...back });
      await new OpenAiProvider("other", profile(), { baseUrl: server.url }).complete(request(history), {});
      expect(Object.keys(sent(2))).toEqual(["role", "content", "tool_calls"]);
      server.stop();
    }
  });

  test("a server that wants thoughts with every message gets them, and one that takes none gets none", async () => {
    const ok = [data({ choices: [{ delta: { reasoning_content: "Hm." } }] }), data({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })];
    const refuses = (message: string) => ({ status: 400, body: JSON.stringify({ error: { message } }) });
    const own = (content: string, more = {}) => ({ role: "assistant", content, ...more });
    const sent = (n: number) => (server!.bodies[n]!.messages as Record<string, unknown>[]).filter((m) => m.role === "assistant");

    const wanted = refuses("The `reasoning_content` in the thinking mode must be passed back to the API.");
    server = sseServer([wanted, wanted, ok]);
    const elsewhere: Message = { role: "assistant", text: "from another model", toolCalls: [] };
    await new OpenAiProvider("m", profile(), { baseUrl: server.url }).complete(request([{ role: "user", text: "a" }, elsewhere, { role: "user", text: "b" }]), {});
    expect(sent(2)).toEqual([own("from another model", { reasoning_content: "" })]);
    server.stop();

    server = sseServer([ok, refuses("property 'reasoning_content' is unsupported"), ok, ok, refuses("reasoning_effort is not supported")]);
    const p = new OpenAiProvider("m", profile(), { baseUrl: server.url });
    const first = (await p.complete(request([{ role: "user", text: "a" }]), {})).message;
    await p.complete(request([{ role: "user", text: "a" }, first, { role: "user", text: "b" }]), {});
    expect(sent(1)).toEqual([own("ok", { reasoning_content: "Hm." })]);
    expect(sent(2)).toEqual([own("ok")]);
    await p.complete(request([{ role: "user", text: "a" }, first, { role: "user", text: "c" }]), {});
    expect(sent(3)).toEqual([own("ok")]);
    await expect(p.complete(request([{ role: "user", text: "d" }]), {})).rejects.toThrow("reasoning_effort");
    expect(server.bodies).toHaveLength(5);
  });

  test("however a server words its refusal of thoughts, and whoever is behind it the next time, the turn goes on", async () => {
    const ok = [data({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })];
    const refuses = (status: number, message: string) => ({ status, body: JSON.stringify({ error: { message } }) });
    const thought = { role: "assistant", text: "hi", toolCalls: [] } as const;
    server = sseServer([
      // It quotes the thought, which has words in it that a demand would have.
      refuses(422, 'extra_forbidden: reasoning_content: Extra inputs are not permitted, input: "I must read it, that is required"'), ok,
      // Another server behind the same address wants them.
      refuses(400, "reasoning_content is missing"), ok,
      // And one sends its refusal as an answer.
      [data({ error: { code: 400, message: "Provider returned error", metadata: { raw: "`reasoning_content` is not allowed" } } })], ok,
      refuses(400, "too many reasoning tokens"), refuses(400, "too many reasoning tokens"), refuses(400, "too many reasoning tokens"), ok,
    ]);
    const p = new OpenAiProvider("m", profile(), { baseUrl: server.url });
    const from = `${server.url} m`;
    const history: Message[] = [{ role: "user", text: "a" }, { ...thought, toolCalls: [], raw: { wire: "openai", content: { role: "assistant", content: "hi" }, thoughts: { from, fields: { reasoning_content: "I must read it" } } } }, { role: "user", text: "b" }];
    const ways = () => server!.bodies.map((b) => (b.messages as Record<string, unknown>[])[2]!.reasoning_content);
    for (let i = 0; i < 3; i++) expect((await p.complete(request(history), {})).message.text).toBe("ok");
    expect(ways()).toEqual(["I must read it", undefined, undefined, "I must read it", "I must read it", undefined]);
    // What is no refusal of thoughts changes nothing.
    await expect(p.complete(request(history), {})).rejects.toThrow("too many reasoning tokens");
    await p.complete(request(history), {});
    expect(ways().at(-1)).toBeUndefined();
  });

  test("signed thoughts stay apart, and the plain text is kept for a server that wants it", async () => {
    const part = (id: string, d: string) => ({ type: "reasoning.encrypted", id, data: d, index: 0 });
    const wanted = { status: 400, body: JSON.stringify({ error: { message: "reasoning_content must be passed back" } }) };
    const ok = [data({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })];
    server = sseServer([[data({ choices: [{ delta: { reasoning_content: "Hm.", reasoning_details: [part("a", "AA=="), part("b", "BB==")] } }] }), data({ choices: [{ delta: { content: "ok", reasoning_details: [] }, finish_reason: "stop" }] })], wanted, wanted, ok]);
    const p = new OpenAiProvider("m", profile(), { baseUrl: server.url });
    const first = (await p.complete(request([{ role: "user", text: "a" }]), {})).message;
    await p.complete(request([{ role: "user", text: "a" }, first, { role: "user", text: "b" }]), {});
    const sent = (n: number) => (server!.bodies[n]!.messages as Record<string, unknown>[])[2]!;
    expect(sent(1)).toEqual({ role: "assistant", content: "ok", reasoning_details: [part("a", "AA=="), part("b", "BB==")] });
    expect(sent(3)).toMatchObject({ reasoning_content: "Hm." });
  });

  test("arguments with a small mistake inside a text are read as they were meant, and go back mended", () => {
    const sent = '{"command": "grep \\d\\$ a\n\tb \\"c\\" \\\\n it\\\'s", "n": 1}';
    expect(() => JSON.parse(sent)).toThrow();
    const meant = { command: "grep \\d\\$ a\n\tb \"c\" \\n it's", n: 1 };
    expect(parseArgs(sent)).toEqual(meant);
    expect(JSON.parse(argsToSend(sent))).toEqual(meant);
    for (const broken of ['{"a": "b', '{"a": 1,, }', "[1]", "7"]) expect(parseArgs(broken)).toEqual({ __invalid_json: broken });
    expect(argsToSend("")).toBe("{}");
  });

  test("a model that forgot to write its backslashes twice means a backslash, and is asked again where that is not sure", () => {
    for (const [sent, meant] of [
      [String.raw`{"pattern":"\bfoo\d+\b"}`, { pattern: String.raw`\bfoo\d+\b` }],
      [String.raw`{"path":"C:\dir\new\users\test.txt"}`, { path: String.raw`C:\dir\new\users\test.txt` }],
      [String.raw`{"command":"grep -P '\bfoo\d' a"}`, { command: String.raw`grep -P '\bfoo\d' a` }],
      [String.raw`{"command":"echo \$HOME\nls"}`, { command: "echo \\$HOME\nls" }],
      [String.raw`{"path":"a.js","content":"const re = /\d+/;\nfoo();\n"}`, { path: "a.js", content: "const re = /\\d+/;\nfoo();\n" }],
    ] as const) expect(parseArgs(sent)).toEqual(meant);
    for (const unsure of [String.raw`{"command":"del build\new\*.log"}`, String.raw`{"path":"a.ini","content":"dir=C:\data\new"}`]) expect(parseArgs(unsure)).toEqual({ __invalid_json: unsure });
  });
});

describe("google wire", () => {
  test("assembles parts, keeps signatures for replay, and maps usage", async () => {
    server = sseServer([
      [
        data({ candidates: [{ content: { parts: [{ text: "Check" }] } }], modelVersion: "gemini-x" }),
        data({ candidates: [{ content: { parts: [{ text: "ing." }] } }] }),
        data({ candidates: [{ content: { parts: [{ functionCall: { name: "read", args: { path: "a.txt" } }, thoughtSignature: "SIG" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 20, thoughtsTokenCount: 5, cachedContentTokenCount: 150 } }),
      ],
      [data({ candidates: [{ content: { parts: [{ text: "done" }] }, finishReason: "STOP" }] })],
    ]);
    const p = new GoogleProvider("gemini-x", profile({ wire: "google" }), { baseUrl: server.url + "/v1beta", apiKey: "gk" });
    const history: Message[] = [{ role: "user", text: "hi" }];
    const r = await p.complete(request(history), {});
    expect(r.message.text).toBe("Checking.");
    expect(r.stop).toBe("tool_use");
    expect(r.message.toolCalls).toHaveLength(1);
    expect(r.message.toolCalls[0]).toMatchObject({ name: "read", input: { path: "a.txt" } });
    expect(r.usage).toEqual({ input: 50, output: 25, cacheRead: 150, cacheWrite: 0 });
    expect(server.paths[0]).toBe("/v1beta/models/gemini-x:streamGenerateContent?alt=sse");
    expect(server.headers[0]!.get("x-goog-api-key")).toBe("gk");
    const decl = (server.bodies[0]!.tools as { functionDeclarations: { parameters: Record<string, unknown> }[] }[])[0]!.functionDeclarations[0]!;
    expect("additionalProperties" in decl.parameters).toBe(false);

    history.push(r.message, { role: "tool", results: [{ id: r.message.toolCalls[0]!.id, name: "read", output: "A", isError: false }] }, { role: "user", text: "also this" });
    await p.complete(request(history), {});
    const contents = server.bodies[1]!.contents as { role: string; parts: Record<string, unknown>[] }[];
    expect(contents.map((c) => c.role)).toEqual(["user", "model", "user"]);
    expect(contents[1]!.parts).toEqual([{ text: "Checking." }, { functionCall: { name: "read", args: { path: "a.txt" } }, thoughtSignature: "SIG" }]);
    expect(contents[2]!.parts).toEqual([{ functionResponse: { name: "read", response: { output: "A" } } }, { text: "also this" }]);
  });
});

describe("anthropic wire", () => {
  const usage = { input_tokens: 12, output_tokens: 1, cache_read_input_tokens: 900, cache_creation_input_tokens: 40 };
  const stream = (blocks: Record<string, unknown>[][], stop: string) => [
    event("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [], stop_reason: null, stop_sequence: null, usage } }),
    ...blocks.flatMap(([start, ...deltas], index) => [
      event("content_block_start", { index, content_block: start }),
      ...deltas.map((delta) => event("content_block_delta", { index, delta })),
      event("content_block_stop", { index }),
    ]),
    event("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 55 } }),
    event("message_stop", {}),
  ];
  const opus = resolveProfile("claude-opus-5-6", loadBuiltinProfiles())!;

  test("sends the profile's settings, parses the stream, and replays thinking blocks unchanged", async () => {
    server = sseServer([
      stream([
        [{ type: "thinking", thinking: "", signature: "" }, { type: "signature_delta", signature: "SIG" }],
        [{ type: "text", text: "" }, { type: "text_delta", text: "Reading " }, { type: "text_delta", text: "it." }],
        [{ type: "tool_use", id: "toolu_1", name: "read", input: {} }, { type: "input_json_delta", partial_json: '{"path":' }, { type: "input_json_delta", partial_json: '"a.txt"}' }],
      ], "tool_use"),
      stream([[{ type: "text", text: "" }, { type: "text_delta", text: "ok" }]], "end_turn"),
    ]);
    const p = new AnthropicProvider("claude-opus-5-6", opus, { baseUrl: server.url, apiKey: "sk-test" });
    let streamed = "";
    const history: Message[] = [{ role: "user", text: "hi" }];
    const doing: string[] = [];
    const r = await p.complete(request(history), { onText: (d) => (streamed += d), onActivity: (a) => doing.push(a.kind === "tool" ? a.name : a.kind) });
    expect(streamed).toBe("Reading it.");
    // Said as each block starts, so a screen has something to show through a long thought or a large file.
    expect(doing).toEqual(["thinking", "read"]);
    expect(r.stop).toBe("tool_use");
    expect(r.message.toolCalls).toEqual([{ id: "toolu_1", name: "read", input: { path: "a.txt" } }]);
    expect(r.usage).toEqual({ input: 12, output: 55, cacheRead: 900, cacheWrite: 40 });

    const body = server.bodies[0]!;
    expect(body).toMatchObject({
      model: "claude-opus-5-6", max_tokens: 64000, stream: true, system: "SYS", cache_control: { type: "ephemeral" },
      thinking: { type: "adaptive", display: "updates" }, fallbacks: "default",
    });
    expect(server.headers[0]!.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
    expect(server.headers[0]!.get("anthropic-beta")).toContain("thinking-display-updates-2026-08-18");
    expect(body.tools).toEqual(tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema, eager_input_streaming: true })));

    history.push(r.message, { role: "tool", results: [{ id: "toolu_1", name: "read", output: "A", isError: false }] }, { role: "user", text: "steer" });
    expect((await p.complete(request(history), {})).stop).toBe("end");
    const sent = server.bodies[1]!.messages as { role: string; content: Record<string, unknown>[] }[];
    expect(sent.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(sent[1]!.content[0]).toMatchObject({ type: "thinking", signature: "SIG" });
    expect(sent[1]!.content.map((b) => b.type)).toEqual(["thinking", "text", "tool_use"]);
    expect(sent[2]!.content).toEqual([{ type: "tool_result", tool_use_id: "toolu_1", content: "A", is_error: false }, { type: "text", text: "steer" }]);
  });

  test("the notes a model writes between its steps are shown and kept as what it said, and no other thought is", async () => {
    const thinks = (text: string) => [{ type: "thinking", thinking: "", signature: "" }, ...(text ? [{ type: "thinking_delta", thinking: text.slice(0, 9) }, { type: "thinking_delta", thinking: text.slice(9) }] : []), { type: "signature_delta", signature: "S" }];
    const call = (id: string) => [{ type: "tool_use", id, name: "read", input: {} }, { type: "input_json_delta", partial_json: '{"path":"a.txt"}' }];
    const turn = stream([thinks(""), [{ type: "text", text: "" }, { type: "text_delta", text: "I look." }], thinks("The test reads the clock."), call("t1"), thinks("Next, its helper."), call("t2")], "tool_use");
    server = sseServer([turn, turn]);
    let heard = "";
    const ask = async (model: string) => {
      heard = "";
      const r = await new AnthropicProvider(model, opus, { baseUrl: server!.url, apiKey: "sk-test" }).complete(request([{ role: "user", text: "hi" }]), { onText: (text) => (heard += text) });
      return r.message;
    };
    const message = await ask("claude-opus-5-6");
    expect(heard).toBe("I look.\n\nThe test reads the clock.\n\nNext, its helper.");
    expect(message.text).toBe(heard);
    expect((message.raw!.content as { thinking?: string }[])[2]!.thinking).toBe("The test reads the clock.");
    // An older model is not asked for them, and what it sends as a thought is one.
    expect((await ask("claude-opus-4-6")).text).toBe("I look.");
    expect(heard).toBe("I look.");
    expect(server.bodies[1]!.thinking).toEqual({ type: "adaptive" });
  });

  test("a note with nothing after it is no answer, and one that is taken back leaves no trace", async () => {
    const note = [{ type: "thinking", thinking: "", signature: "" }, { type: "thinking_delta", thinking: "Next I change the file." }];
    const signed = [...note, { type: "signature_delta", signature: "S" }];
    const words = (text: string) => [{ type: "text", text: "" }, { type: "text_delta", text }];
    const taken = stream([signed, words("The cau"), words("The cause is X.")], "end_turn");
    const ended = taken.findIndex((e) => e.includes("The cau\"")) + 1;
    server = sseServer([stream([signed], "end_turn"), stream([words("Half."), note], "max_tokens"), taken.map((e, i) => (i === ended ? e.replace('"index":1', '"index":1,"incomplete":true') : i > ended ? e.replace('"index":2', '"index":1') : e))]);
    const ask = async () => (await new AnthropicProvider("claude-opus-5-6", { ...opus, anthropic: { ...opus.anthropic, fallbacks: false } }, { baseUrl: server!.url, apiKey: "sk-test" }).complete(request([{ role: "user", text: "hi" }]), {})).message;
    expect((await ask()).text).toBe("");
    // Asked for with its own header also where nothing else needs one.
    expect(server.headers[0]!.get("anthropic-beta")).toBe("thinking-display-updates-2026-08-18");
    expect(server.bodies[0]!.fallbacks).toBeUndefined();
    expect((await ask()).raw!.content).toEqual([{ type: "text", text: "Half." }]);
    expect((await ask()).text).toBe("Next I change the file.\n\nThe cause is X.");
  });

  test("a profile without the extras sends a plain request", async () => {
    server = sseServer([stream([[{ type: "text", text: "" }, { type: "text_delta", text: "no" }]], "refusal")]);
    const generic = resolveProfile("claude-something-new", loadBuiltinProfiles())!;
    expect(generic.id).toBe("claude-generic");
    const r = await new AnthropicProvider("claude-something-new", generic, { baseUrl: server.url, apiKey: "sk-test" }).complete(request([{ role: "user", text: "hi" }]), {});
    expect(r.stop).toBe("refusal");
    const body = server.bodies[0]!;
    for (const key of ["thinking", "fallbacks", "betas", "output_config"]) expect(key in body).toBe(false);
    expect(server.headers[0]!.get("anthropic-beta")).toBeNull();
  });

  test("an OAuth token presents the request as Claude Code: Bearer auth, oauth beta, the identity system block, and the cli app header", async () => {
    server = sseServer([stream([[{ type: "text", text: "" }, { type: "text_delta", text: "ok" }]], "end_turn")]);
    const p = new AnthropicProvider("claude-opus-5-6", opus, { baseUrl: server.url, token: async () => "oauth-tok" });
    expect((await p.complete(request([{ role: "user", text: "hi" }]), {})).message.text).toBe("ok");
    expect(server.headers[0]!.get("authorization")).toBe("Bearer oauth-tok");
    expect(server.headers[0]!.get("anthropic-beta")).toContain("oauth-2025-04-20");
    expect(server.headers[0]!.get("x-app")).toBe("cli");
    expect(server.bodies[0]!.system).toEqual([
      { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." },
      { type: "text", text: "SYS" },
    ]);
  });
});

describe("pictures from tools", () => {
  const image = { mime: "image/png", data: "QUJD" };
  const history: Message[] = [
    { role: "user", text: "look" },
    { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "read", input: { path: "a.png" } }] },
    { role: "tool", results: [{ id: "c1", name: "read", output: "a.png: PNG picture, 1 KB.", isError: false, images: [image] }] },
  ];

  test("anthropic carries the picture inside the tool result", async () => {
    const { toAnthropicMessages } = await import("../../src/providers/anthropic.ts");
    expect(toAnthropicMessages(history)[2]!.content).toEqual([
      { type: "tool_result", tool_use_id: "c1", is_error: false, content: [{ type: "text", text: "a.png: PNG picture, 1 KB." }, { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } }] },
    ]);
  });

  test("openai chat and responses send the picture in a user message after the tool result", async () => {
    const { toOpenAiMessages } = await import("../../src/providers/openai.ts");
    const { toResponsesInput } = await import("../../src/providers/responses.ts");
    expect(toOpenAiMessages("S", history).slice(3)).toEqual([
      { role: "tool", tool_call_id: "c1", content: "a.png: PNG picture, 1 KB." },
      { role: "user", content: [{ type: "text", text: "The pictures returned by the tool calls above:" }, { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } }] },
    ]);
    expect(toResponsesInput(history).slice(2)).toEqual([
      { type: "function_call_output", call_id: "c1", output: "a.png: PNG picture, 1 KB." },
      { role: "user", content: [{ type: "input_text", text: "The pictures returned by the tool calls above:" }, { type: "input_image", image_url: "data:image/png;base64,QUJD" }] },
    ]);
  });

  test("google sends the picture as inline data beside the function response", async () => {
    const { toGoogleContents } = await import("../../src/providers/google.ts");
    expect(toGoogleContents(history)[2]).toEqual({ role: "user", parts: [{ functionResponse: { name: "read", response: { output: "a.png: PNG picture, 1 KB." } } }, { inlineData: { mimeType: "image/png", data: "QUJD" } }] });
  });

  test("a result without a picture is sent exactly as before", async () => {
    const { toAnthropicMessages } = await import("../../src/providers/anthropic.ts");
    const plain: Message[] = [{ role: "tool", results: [{ id: "c1", name: "read", output: "text", isError: false }] }];
    expect(toAnthropicMessages(plain)[0]!.content).toEqual([{ type: "tool_result", tool_use_id: "c1", content: "text", is_error: false }]);
  });
});

test("each model offers only the effort levels it accepts", async () => {
  const { effortLevels, loadBuiltinProfiles, resolveProfile } = await import("../../src/model/profile.ts");
  const profiles = loadBuiltinProfiles();
  const levels = (model: string) => effortLevels(resolveProfile(model, profiles)!, model);
  // Nothing is sent when the user chose no level, so the default is the model's own.
  expect(levels("claude-opus-5-6")).toEqual({ levels: ["low", "medium", "high", "xhigh", "max"], default: "medium" });
  expect(levels("claude-sonnet-5-6").default).toBe("medium");
  expect(levels("claude-opus-4-8").default).toBe("high");
  expect(levels("claude-fable-5-2").default).toBe("high");
  expect(levels("claude-haiku-5-5").default).toBe("medium");
  // Older models take fewer levels, or none.
  expect(levels("claude-opus-4-6").levels).toEqual(["low", "medium", "high", "max"]);
  expect(levels("claude-opus-4-5-20251101").levels).toEqual(["low", "medium", "high"]);
  expect(levels("claude-haiku-4-5").levels).toEqual([]);
  expect(levels("gpt-5.5").levels).toEqual(["none", "low", "medium", "high"]);
  expect(levels("o3-mini").levels).toEqual(["low", "medium", "high"]);
  expect(levels("gpt-4o").levels).toEqual([]);
  expect(levels("some-local-model").levels).toEqual([]);
});

test("Claude with no key at all says how to save one, not the SDK's list of credential sources", async () => {
  const names = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];
  const saved = names.map((name) => process.env[name]);
  for (const name of names) delete process.env[name];
  try {
    const p = new AnthropicProvider("claude-opus-5-6", loadBuiltinProfiles().find((x) => x.id === "claude-opus")!, { baseUrl: "http://127.0.0.1:1" });
    const failure = await p.complete({ system: "s", tools: [], messages: [{ role: "user", text: "hi" }] }, {}).then(() => undefined, (e: Error) => e.message);
    expect(failure).toBe("No Anthropic API key was found. Save one with `keyser login anthropic`, or set ANTHROPIC_API_KEY.");
  } finally {
    names.forEach((name, i) => { if (saved[i] !== undefined) process.env[name] = saved[i]; });
  }
});
