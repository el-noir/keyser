import { expect, test } from "bun:test";
import { join } from "node:path";
import { Agent, type CompactResult } from "../../src/loop/agent.ts";
import { isOverflow, renderTranscript } from "../../src/loop/compact.ts";
import { AnthropicProvider } from "../../src/providers/anthropic.ts";
import { ResponsesProvider } from "../../src/providers/responses.ts";
import { toolsFor } from "../../src/tools/index.ts";
import type { Message, ModelRequest, ModelResponse, Provider } from "../../src/types.ts";
import { profile, tmp } from "../helpers.ts";

/** A model whose replies are computed from the request, so a test can see exactly what each call was sent. */
class Scripted implements Provider {
  requests: ModelRequest[] = [];
  constructor(private reply: (req: ModelRequest, n: number) => { text?: string; call?: { name: string; input: Record<string, unknown> }; input?: number }) {}
  async complete(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(structuredClone(req));
    const r = this.reply(req, this.requests.length);
    const toolCalls = r.call ? [{ ...r.call, id: `c${this.requests.length}` }] : [];
    return { message: { role: "assistant", text: r.text ?? "", toolCalls }, stop: toolCalls.length ? "tool_use" : "end", usage: { input: r.input ?? 100, output: 10, cacheRead: 0, cacheWrite: 0 }, model: "scripted" };
  }
}

const NOTES = "1. The user asked to list the folder three times.\n2. Done so far: ran ls twice.\n5. Next: run it once more, then report.";
const isSummary = (req: ModelRequest) => req.tools.length === 0 && req.messages[0]?.role === "user" && req.messages[0].text.includes("<transcript>");

function make(provider: Provider, window?: number) {
  const cwd = tmp();
  const p = profile({ maxOutputTokens: 1000, ...(window ? { contextWindow: window } : {}) });
  const seen: (CompactResult | "working")[] = [];
  const agent = new Agent({ provider, profile: p, model: "test/scripted", system: "SYSTEM", tools: toolsFor(p), cwd, spillDir: join(cwd, ".out"), onCompact: (r) => seen.push(r) });
  return { agent, seen };
}

test("a conversation near the model's limit is replaced by the model's own notes, and the work carries on", async () => {
  // Each call reports more input than the last, as a growing conversation does. Room for input is 11,000 - 1,000.
  const provider = new Scripted((req, n) => {
    if (isSummary(req)) return { text: NOTES };
    if (req.messages[0]?.role === "user" && req.messages[0].text.includes("replaced by these notes")) return { text: "All three listings are done.", input: 900 };
    return { call: { name: "bash", input: { command: "echo listing" } }, input: n * 4500 };
  });
  const { agent, seen } = make(provider, 11_000);
  const front = { rules: '<project-instructions file="AGENTS.md">\nAlways answer in French.\n</project-instructions>\n\n<memory about="this project">\n- Ports start at 7000.\n</memory>', files: "<project-files>\nold.txt\n</project-files>" };
  const result = await agent.run("list the folder three times, and nothing else", undefined, front);
  expect(result.status).toBe("done");
  expect(result.text).toBe("All three listings are done.");

  // Calls one and two grow past four fifths of the room, so the third call is the summary, made with no tools.
  const summary = provider.requests[2]!;
  expect(isSummary(summary)).toBe(true);
  expect(summary.system).toContain("hand-over notes");
  const transcript = (summary.messages[0] as { text: string }).text;
  expect(transcript).toContain("list the folder three times");
  expect(transcript).toContain('CALL bash {"command":"echo listing"}');
  expect(transcript).toContain("RESULT bash:\nlisting");

  // The call after it carries the notes instead of the history, with the project's rules kept word for word.
  const after = provider.requests[3]!;
  expect(after.messages).toHaveLength(1);
  const carried = (after.messages[0] as { text: string }).text;
  expect(carried).toContain("Always answer in French.");
  expect(carried).toContain("Next: run it once more");
  expect(carried).toContain("do not start over");
  // Nor does a summary round off what was asked for, or what was remembered.
  expect(carried).toStartWith(`${front.rules}\n\n[The conversation so far`);
  expect(carried).toContain("What the user wrote last, word for word:\n\nlist the folder three times, and nothing else\n\n");
  expect(carried).toContain("Ports start at 7000.");
  expect(carried).not.toContain("old.txt");
  expect(after.tools.length).toBeGreaterThan(0);
  expect(seen).toEqual(["working", { done: true, before: 9010, messagesBefore: 5 }]);
  // The summary's own tokens are counted with the rest.
  expect(result.summary.input_tokens).toBe(4500 + 9000 + 100 + 900);
  expect(result.summary.turns).toBe(3);
});

test("where the limit is not known, a request the provider refuses as too long is summarised and sent again", async () => {
  let refused = 0;
  const provider: Provider & { requests: ModelRequest[] } = {
    requests: [],
    async complete(req) {
      this.requests.push(structuredClone(req));
      const reply = (text: string): ModelResponse => ({ message: { role: "assistant", text, toolCalls: [] }, stop: "end", usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 }, model: "scripted" });
      if (isSummary(req)) return reply(NOTES);
      if (req.messages.length >= 5 && refused++ === 0) throw new Error("HTTP 400 from api.example: This model's maximum context length is 8192 tokens. However, your messages resulted in 9000 tokens.");
      return reply(`reply to ${req.messages.length} messages`);
    },
  };
  const { agent, seen } = make(provider);
  await agent.run("one");
  await agent.run("two");
  const third = await agent.run("three");
  expect(third.status).toBe("done");
  expect(third.text).toBe("reply to 1 messages");
  expect(seen.filter((s) => s !== "working")).toEqual([{ done: true, before: 110, messagesBefore: 5 }]);
  // The newest request was in the transcript, so the notes cover it.
  expect((provider.requests.find(isSummary)!.messages[0] as { text: string }).text).toContain("USER:\nthree");
});

test("an error that is not about length is not answered with a summary, and a short conversation is left alone", async () => {
  const provider: Provider = { complete: async () => { throw new Error("HTTP 401 from api.example: bad key"); } };
  const { agent, seen } = make(provider);
  const result = await agent.run("hello");
  expect(result.status).toBe("error");
  expect(seen).toEqual([]);
  expect(await agent.compact()).toEqual({ done: false, before: 0, messagesBefore: 1 });
});

test("the transcript keeps the start and the end when it must be cut, and cuts long tool output first", () => {
  const messages: Message[] = [
    { role: "user", text: "the task" },
    { role: "assistant", text: "", toolCalls: [{ id: "1", name: "bash", input: { command: "cat big" } }] },
    { role: "tool", results: [{ id: "1", name: "bash", output: "x".repeat(50_000), isError: false }] },
    { role: "assistant", text: "the last word", toolCalls: [] },
  ];
  const whole = renderTranscript(messages, 100_000);
  expect(whole.length).toBeLessThan(3000);
  expect(whole).toContain("characters left out");
  const tight = renderTranscript(messages, 400);
  expect(tight.startsWith("USER:\nthe task")).toBe(true);
  expect(tight.endsWith("the last word")).toBe(true);
  expect(tight).toContain("the middle of the transcript was left out");
});

test("providers' own words for a request that is too long are recognised", () => {
  for (const text of [
    "Anthropic API error 400: prompt is too long: 210000 tokens > 200000 maximum",
    "HTTP 400 from api.openai.com: {\"error\":{\"code\":\"context_length_exceeded\"}}",
    "This model's maximum context length is 128000 tokens",
    "HTTP 400: The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).",
    "HTTP 413 from openrouter.ai: Request too large",
  ]) expect(isOverflow(new Error(text))).toBe(true);
  for (const text of ["HTTP 401: invalid x-api-key", "Rate limited after retries", "The model stream ended without a finish reason"]) expect(isOverflow(new Error(text))).toBe(false);
});

test("a summary that fails is not attempted again before every step", async () => {
  const provider = new Scripted((req, n) => {
    if (isSummary(req)) return { text: "" };
    return n < 6 ? { call: { name: "bash", input: { command: "echo step" } }, input: 9500 } : { text: "finished", input: 9500 };
  });
  const { agent, seen } = make(provider, 11_000);
  const result = await agent.run("do several steps");
  expect(result.status).toBe("done");
  // Asked for once more when it came back empty, and then left alone for the rest of the task.
  expect(provider.requests.filter(isSummary)).toHaveLength(2);
  expect(seen.filter((s) => s !== "working")).toEqual([{ done: false, before: 9510, messagesBefore: 3, error: "the model returned no notes" }]);
});

test("what was typed since the last request goes through every summary word for word, and notes the program wrote do not", async () => {
  const provider = new Scripted((req) => (isSummary(req) ? { text: NOTES } : { text: "ok" }));
  const { agent } = make(provider, 100_000);
  await agent.run("an older request", undefined, { rules: "RULES", files: "" });
  agent.steer("The user undid a change.", true);
  const run = agent.run("In pom.xml change <memory>512m</memory> to <memory>2g</memory>");
  agent.steer("STOP: only rename it");
  await run;
  const text = () => (agent.messages[0] as { text: string }).text;
  for (let i = 0; i < 3; i++) {
    agent.messages.push({ role: "assistant", text: `step ${i}`, toolCalls: [] });
    expect((await agent.compact()).done).toBe(true);
    expect(agent.messages).toHaveLength(1);
    expect(text()).toStartWith("RULES\n\n[The conversation");
    expect(text().split("RULES")).toHaveLength(2);
    expect(text()).toContain("word for word:\n\nIn pom.xml change <memory>512m</memory> to <memory>2g</memory>\n\nSTOP: only rename it\n\n[End");
  }
  // The next summary sees the notes of the one before it, and not the rules, which it cannot change.
  const transcript = (provider.requests.at(-1)!.messages[0] as { text: string }).text;
  expect(transcript).toContain("ran ls twice");
  expect(transcript).not.toContain("RULES");
  // The same after the conversation was saved and opened again.
  const again = make(provider, 100_000).agent;
  again.messages.push(...(JSON.parse(JSON.stringify(agent.messages)) as typeof agent.messages));
  await again.run("and now the next thing");
  await again.compact();
  expect((again.messages[0] as { text: string }).text).toContain("word for word:\n\nand now the next thing\n\n[End");
});

test("where a summary leaves little room, the work goes on for a few steps before the next one", async () => {
  // 6,000 tokens are there from the start and every step adds 300, with room for 7,500 and a summary at 6,000.
  let steps = 0;
  const provider = new Scripted((req) => {
    if (isSummary(req)) return { text: NOTES };
    return ++steps > 20 ? { text: "done" } : { call: { name: "bash", input: { command: `echo ${steps}` } }, input: 6000 + 150 * (req.messages.length - 1) };
  });
  const { agent, seen } = make(provider, 8500);
  expect((await agent.run("go")).status).toBe("done");
  expect(seen.filter((r) => r !== "working").length).toBeLessThanOrEqual(5);
});

test.each([
  ["Anthropic", "messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.", [{ type: "thinking", thinking: "", signature: "OLD" }, { type: "text", text: "Done." }]],
  ["OpenAI", "The encrypted content for item rs_1 could not be verified. Reason: Encrypted content organization_id did not match the target organization.", [{ type: "reasoning", id: "rs_1", encrypted_content: "OLD", summary: [] }, { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] }]],
])("a saved conversation that %s refuses for the thoughts in it goes on without them", async (maker, words, content) => {
  const bodies: string[] = [];
  const sse = (events: [string, object][]) => events.map(([type, more]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`).join("");
  const answer = maker === "OpenAI"
    ? sse([["response.completed", { response: { model: "m", status: "completed", usage: {}, output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Still here." }] }] } }]])
    : sse([["message_start", { message: { model: "m", usage: {} } }], ["content_block_start", { index: 0, content_block: { type: "text", text: "Still here." } }], ["message_delta", { delta: { stop_reason: "end_turn" } }], ["message_stop", {}]]);
  const http = Bun.serve({
    port: 0,
    async fetch(req) {
      bodies.push(await req.text());
      if (bodies.at(-1)!.includes("OLD")) return Response.json({ error: { type: "invalid_request_error", message: words } }, { status: 400 });
      return new Response(answer, { headers: { "content-type": "text/event-stream" } });
    },
  });
  try {
    const baseUrl = `http://127.0.0.1:${http.port}`;
    const { agent } = make(maker === "OpenAI" ? new ResponsesProvider("m", profile(), { baseUrl, token: "t" }) : new AnthropicProvider("m", profile(), { baseUrl, apiKey: "sk-test" }));
    agent.messages.push({ role: "user", text: "first" }, { role: "assistant", text: "Done.", toolCalls: [], raw: { wire: maker === "OpenAI" ? "responses" : "anthropic", content } });
    expect(await agent.run("more")).toMatchObject({ status: "done", text: "Still here." });
    // What was said is all still there, and the next request is not refused again.
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain("Done.");
    await agent.run("and more");
    expect(bodies).toHaveLength(3);
  } finally {
    http.stop(true);
  }
});
