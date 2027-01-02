import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "../../src/loop/agent.ts";
import { OpenAiProvider } from "../../src/providers/openai.ts";
import { isLocal } from "../../src/providers/http.ts";
import { roomOn } from "../../src/providers/room.ts";
import { toolsFor } from "../../src/tools/index.ts";
import type { Message } from "../../src/types.ts";
import { data, profile, tmp } from "../helpers.ts";

/** A model server of some kind: what it answers about itself, and "ok" to every message. */
function server(about: Record<string, unknown>, loads?: (model: string) => void, dense = false) {
  const keys = new Set<string | null>();
  const sent: { messages: { role: string; content: string }[]; max_tokens: number }[] = [];
  const s = Bun.serve({
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      keys.add(req.headers.get("authorization"));
      if (req.method === "GET") return pathname in about ? Response.json(about[pathname]) : new Response("no", { status: 404 });
      const body = (await req.json()) as (typeof sent)[number] & { model: string };
      if (pathname === "/api/generate") {
        loads?.(body.model);
        return Response.json({ done: true });
      }
      sent.push(body);
      const all = JSON.stringify(body.messages);
      const letters = all.length + (dense ? 3 * (all.match(/读/g) ?? []).length : 0);
      const text = body.messages[0]!.content.includes("hand-over notes") ? "What was asked for: a lot of reading. Next: go on." : "ok";
      return new Response(data({ choices: [{ delta: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: Math.ceil(letters / 4), completion_tokens: 2 } }), { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { url: `http://127.0.0.1:${s.port}/v1`, sent, about, keys, stop: () => s.stop(true) };
}

let s: ReturnType<typeof server>;
afterEach(() => s?.stop());

const ask = (text: string) => ({ system: "S", tools: [], messages: [{ role: "user", text }] as Message[] });

describe("how much a server on this machine lets the model read", () => {
  test("is asked in the way each kind of server answers", async () => {
    for (const [about, tokens] of [
      [{ "/api/ps": { models: [{ name: "m:latest", context_length: 4096 }] } }, 4096],
      [{ "/api/v0/models": { data: [{ id: "other", loaded_context_length: 1 }, { id: "m", loaded_context_length: 8192 }] } }, 8192],
      [{ "/props": { default_generation_settings: { n_ctx: 32768 } } }, 32768],
      [{ "/v1/models": { data: [{ id: "m", max_model_len: 65536 }] } }, 65536],
      [{ "/v1/models": { data: [{ id: "m" }] } }, undefined],
      [{}, undefined],
    ] as const) {
      s = server(about);
      expect((await roomOn(s.url, "m"))?.tokens).toBe(tokens!);
      s.stop();
    }
  });

  test("a model that Ollama has not loaded yet is loaded first, since only then it is settled", async () => {
    s = server({ "/api/ps": { models: [] } }, (model) => (s.about["/api/ps"] = { models: [{ name: model, context_length: 16384 }] }));
    expect((await roomOn(s.url, "qwen3:8b"))?.tokens).toBe(16384);
  });

  test("with too little for Keyser's own instructions nothing is sent, and it says what to do", async () => {
    s = server({ "/api/ps": { models: [{ name: "m:latest", context_length: 4096 }] } });
    const p = new OpenAiProvider("m", profile(), { baseUrl: s.url });
    const agent = new Agent({ provider: p, profile: profile(), model: "ollama/m", system: "rule ".repeat(2000), tools: toolsFor(profile()), cwd: tmp(), spillDir: tmp() });
    const r = await agent.run("hi");
    expect(r.status).toBe("error");
    expect(r.error).toMatch(/lets m read 4,096 tokens at once\. Keyser's own instructions take about [\d,]+ of them.*OLLAMA_CONTEXT_LENGTH=32768/);
    expect(s.sent).toHaveLength(0);
    // Once the person has given it more, the same session goes on.
    s.about["/api/ps"] = { models: [{ name: "m:latest", context_length: 32768 }] };
    expect((await agent.run("continue")).status).toBe("done");
  });

  test("the answer is held to what is left, and a conversation that no longer fits is summed up instead of cut off", async () => {
    s = server({ "/props": { default_generation_settings: { n_ctx: 8000 } } });
    const p = new OpenAiProvider("m", profile({ maxOutputTokens: 16000 }), { baseUrl: s.url });
    const agent = new Agent({ provider: p, profile: profile({ maxOutputTokens: 16000 }), model: "local/m", system: "S", tools: [], cwd: tmp(), spillDir: tmp() });
    await agent.run("first");
    expect(s.sent[0]!.max_tokens).toBeLessThan(8000);
    for (let i = 0; i < 6; i++) expect((await agent.run(`${i} ${"word ".repeat(1000)}`)).status).toBe("done");
    expect(s.sent.some((b) => b.messages[0]!.content.includes("hand-over notes"))).toBe(true);
    for (const b of s.sent) expect(JSON.stringify(b.messages).length / 4 + b.max_tokens).toBeLessThanOrEqual(8000);
  });

  test("a picture does not count by the letters that carry it", async () => {
    s = server({ "/props": { default_generation_settings: { n_ctx: 8000 } } });
    const p = new OpenAiProvider("m", profile({ vision: true }), { baseUrl: s.url });
    const messages: Message[] = [...ask("look").messages, { role: "assistant", text: "", toolCalls: [{ id: "1", name: "read", input: {} }] }, { role: "tool", results: [{ id: "1", name: "read", output: "a picture", isError: false, images: [{ mime: "image/png", data: "A".repeat(400_000) }] }] }];
    expect((await p.complete({ system: "S", tools: [], messages }, {})).message.text).toBe("ok");
  });

  test("what the server says counts more than what is known about the model, and the key goes along", async () => {
    s = server({ "/v1/models": { data: [{ id: "Gpt-Big", max_model_len: 16_384 }] } });
    const p = new OpenAiProvider("gpt-big", profile({ contextWindow: 200_000 }), { baseUrl: s.url, apiKey: "k" });
    expect((await p.complete(ask("hi"), {})).window).toBe(16_384);
    expect([...s.keys]).toEqual(["Bearer k"]);
  });

  test("a conversation in a script that takes more tokens does not make Keyser's own instructions look too long", async () => {
    s = server({ "/props": { default_generation_settings: { n_ctx: 8192 } } }, undefined, true);
    const p = new OpenAiProvider("m", profile(), { baseUrl: s.url });
    const agent = new Agent({ provider: p, profile: profile(), model: "local/m", system: "rule ".repeat(2000), tools: [], cwd: tmp(), spillDir: tmp() });
    for (let i = 0; i < 6; i++) expect(await agent.run("读".repeat(1500))).toMatchObject({ status: "done" });
  });

  test("names and addresses of this machine and its network are told from those elsewhere", () => {
    for (const host of ["localhost", "ollama", "gpu-box", "0.0.0.0", "127.0.0.1", "192.168.1.5", "172.20.0.2", "100.101.3.4", "box.local", "[::1]", "host.docker.internal"]) expect(isLocal(host)).toBe(true);
    for (const host of ["api.openai.com", "openrouter.ai", "1.2.3.4", "100.20.0.1", "172.40.0.1", "localhost.example.com"]) expect(isLocal(host)).toBe(false);
  });
});
