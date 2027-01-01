// Google Gemini generateContent over fetch (streaming).
import type { Profile } from "../model/profile.ts";
import { type CompleteOptions, type Message, type ModelRequest, type ModelResponse, type Provider, type StopReason, type ToolCall, type Usage, zeroUsage } from "../types.ts";
import { cutShort, refusalIn, trouble } from "./errors.ts";
import { streamSse } from "./http.ts";
import { tokens } from "./parts.ts";

type Part = Record<string, unknown>;
type Content = { role: "user" | "model"; parts: Part[] };

export function toGoogleContents(messages: Message[]): Content[] {
  const out: Content[] = [];
  const pushUser = (parts: Part[]) => {
    const last = out[out.length - 1];
    if (last?.role === "user") last.parts.push(...parts);
    else out.push({ role: "user", parts });
  };
  for (const m of messages) {
    if (m.role === "user") {
      pushUser([{ text: m.text }]);
    } else if (m.role === "tool") {
      pushUser(m.results.map((r) => ({ functionResponse: { name: r.name, response: r.isError ? { error: r.output } : { output: r.output } } })));
      const images = m.results.flatMap((r) => r.images ?? []);
      if (images.length) pushUser(images.map((i) => ({ inlineData: { mimeType: i.mime, data: i.data } })));
    } else if (m.raw?.wire === "google") {
      if ((m.raw.content as Part[]).length) out.push({ role: "model", parts: m.raw.content as Part[] });
    } else {
      const parts: Part[] = [];
      if (m.text) parts.push({ text: m.text });
      for (const c of m.toolCalls) parts.push({ functionCall: { name: c.name, args: c.input } });
      // A turn with nothing in it is refused, and it would be on every later call too.
      if (parts.length) out.push({ role: "model", parts });
    }
  }
  return out;
}

export function buildGoogleBody(profile: Profile, req: ModelRequest): Record<string, unknown> {
  return {
    systemInstruction: { parts: [{ text: req.system }] },
    tools: [
      {
        functionDeclarations: req.tools.map((t) => ({
          name: t.name,
          description: t.description,
          // Gemini takes an OpenAPI subset that has no additionalProperties.
          parameters: { type: "object", properties: t.schema.properties, required: t.schema.required },
        })),
      },
    ],
    contents: toGoogleContents(req.messages),
    generationConfig: { maxOutputTokens: profile.maxOutputTokens, ...(profile.google?.extraGenerationConfig ?? {}) },
  };
}

const STOP: Record<string, StopReason> = { STOP: "end", MAX_TOKENS: "max_tokens", SAFETY: "refusal", PROHIBITED_CONTENT: "refusal", RECITATION: "refusal", BLOCKLIST: "refusal", SPII: "refusal" };

interface Chunk {
  candidates?: { content?: { parts?: Part[] }; finishReason?: string }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number };
  modelVersion?: string;
  promptFeedback?: { blockReason?: string };
  error?: unknown;
}

export class GoogleProvider implements Provider {
  constructor(private model: string, private profile: Profile, private opts: { baseUrl: string; apiKey?: string; secondMs?: number }) {}

  async complete(req: ModelRequest, opts: CompleteOptions): Promise<ModelResponse> {
    const parts: Part[] = [];
    let finish: string | undefined;
    let model = this.model;
    let usage: Usage = zeroUsage();
    let blocked: string | undefined;
    await streamSse(
      {
        url: `${this.opts.baseUrl.replace(/\/$/, "")}/models/${encodeURIComponent(this.model)}:streamGenerateContent?alt=sse`,
        headers: this.opts.apiKey ? { "x-goog-api-key": this.opts.apiKey } : {},
        body: buildGoogleBody(this.profile, req),
      },
      { ...opts, secondMs: this.opts.secondMs },
      (data) => {
        const chunk = data as Chunk;
        if (chunk.error) throw refusalIn(chunk.error, "Gemini error");
        if (chunk.modelVersion) model = chunk.modelVersion;
        if (chunk.promptFeedback?.blockReason) {
          blocked = chunk.promptFeedback.blockReason;
          return "complete";
        }
        const u = chunk.usageMetadata;
        if (u) {
          const cached = tokens(u.cachedContentTokenCount);
          usage = { input: tokens(tokens(u.promptTokenCount) - cached), output: tokens(u.candidatesTokenCount) + tokens(u.thoughtsTokenCount), cacheRead: cached, cacheWrite: 0 };
        }
        const cand = chunk.candidates?.[0];
        if (!cand) return;
        for (const part of cand.content?.parts ?? []) {
          const last = parts[parts.length - 1];
          // Merge plain text deltas so the replayed turn stays compact. Parts carrying anything else are kept whole.
          const plain = (p: Part | undefined) => p !== undefined && typeof p.text === "string" && Object.keys(p).length === 1;
          if (plain(part) && plain(last)) last!.text = String(last!.text) + String(part.text);
          else parts.push({ ...part });
          if (typeof part.text === "string" && !part.thought) opts.onText?.(part.text);
          else if (part.thought) opts.onActivity?.({ kind: "thinking" });
        }
        if (cand.finishReason) finish = cand.finishReason;
        return finish ? "complete" : parts.some((p) => !p.thought) ? "writing" : undefined;
      },
    );
    if (blocked) {
      return { message: { role: "assistant", text: "", toolCalls: [] }, stop: "refusal", usage, model, detail: `blocked: ${blocked}` };
    }
    if (!finish) throw cutShort();
    const toolCalls: ToolCall[] = [];
    let text = "";
    parts.forEach((p, i) => {
      const fc = p.functionCall as { name?: string; args?: Record<string, unknown>; id?: string } | undefined;
      if (fc) toolCalls.push({ id: fc.id ?? `call_${Date.now()}_${i}`, name: fc.name ?? "", input: fc.args ?? {} });
      else if (typeof p.text === "string" && !p.thought) text += p.text;
    });
    let stop = STOP[finish];
    // The rest are its own stumbles, such as a tool call it could not put together. Asked again, it mostly manages.
    if (!stop) throw trouble("damaged", `Gemini stopped with "${finish}"`, { why: "The model stumbled over its own answer." });
    if (stop === "end" && toolCalls.length) stop = "tool_use";
    return { message: { role: "assistant", text, toolCalls, raw: { wire: "google", content: parts } }, stop, usage, model };
  }
}
