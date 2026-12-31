// OpenAI-compatible chat completions over fetch. Covers OpenAI, OpenRouter, vLLM, Ollama and similar servers.
import type { Profile } from "../model/profile.ts";
import { ProviderError, type CompleteOptions, type Message, type ModelRequest, type ModelResponse, type Provider, type StopReason, type ToolCall, type Usage, zeroUsage } from "../types.ts";
import { streamSse } from "./http.ts";

type WireMessage = Record<string, unknown>;

export function toOpenAiMessages(system: string, messages: Message[]): WireMessage[] {
  const out: WireMessage[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.text });
    } else if (m.role === "tool") {
      for (const r of m.results) out.push({ role: "tool", tool_call_id: r.id, content: r.isError ? `ERROR: ${r.output}` : r.output });
      // A tool message carries text only, so pictures follow in a user message.
      const images = m.results.flatMap((r) => r.images ?? []);
      if (images.length) out.push({ role: "user", content: [{ type: "text", text: "The pictures returned by the tool calls above:" }, ...images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.mime};base64,${i.data}` } }))] });
    } else if (m.raw?.wire === "openai") {
      out.push(m.raw.content as WireMessage);
    } else {
      out.push({
        role: "assistant",
        content: m.text || null,
        ...(m.toolCalls.length
          ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input) } })) }
          : {}),
      });
    }
  }
  return out;
}

export function buildOpenAiBody(model: string, profile: Profile, req: ModelRequest): Record<string, unknown> {
  const o = profile.openai ?? {};
  return {
    model,
    messages: toOpenAiMessages(req.system, req.messages),
    tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } })),
    stream: true,
    stream_options: { include_usage: true },
    [o.maxTokensParam ?? "max_tokens"]: profile.maxOutputTokens,
    ...(profile.effort ? { reasoning_effort: profile.effort } : {}),
    ...(o.extraBody ?? {}),
  };
}

const STOP: Record<string, StopReason> = { stop: "end", tool_calls: "tool_use", function_call: "tool_use", length: "max_tokens", content_filter: "refusal" };

interface Chunk {
  model?: string;
  choices?: { delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | null;
  error?: { message?: string };
}

export class OpenAiProvider implements Provider {
  constructor(private model: string, private profile: Profile, private opts: { baseUrl: string; apiKey?: string; backoffMs?: number }) {}

  async complete(req: ModelRequest, opts: CompleteOptions): Promise<ModelResponse> {
    let text = "";
    let finish: string | undefined;
    let model = this.model;
    let usage: Usage = zeroUsage();
    const calls: { id: string; name: string; args: string }[] = [];
    await streamSse(
      {
        url: `${this.opts.baseUrl.replace(/\/$/, "")}/chat/completions`,
        headers: this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {},
        body: buildOpenAiBody(this.model, this.profile, req),
        signal: opts.signal,
        backoffMs: this.opts.backoffMs,
      },
      (data) => {
        const chunk = data as Chunk;
        if (chunk.error) throw new ProviderError(`Model server error: ${chunk.error.message ?? JSON.stringify(chunk.error)}`);
        if (chunk.model) model = chunk.model;
        if (chunk.usage) {
          const cached = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
          usage = { input: (chunk.usage.prompt_tokens ?? 0) - cached, output: chunk.usage.completion_tokens ?? 0, cacheRead: cached, cacheWrite: 0 };
        }
        const choice = chunk.choices?.[0];
        if (!choice) return;
        if (choice.delta?.content) {
          text += choice.delta.content;
          opts.onText?.(choice.delta.content);
        }
        for (const tc of choice.delta?.tool_calls ?? []) {
          const slot = (calls[tc.index ?? 0] ??= { id: "", name: "", args: "" });
          if (tc.id) slot.id = tc.id;
          if (tc.function?.name && !slot.name) opts.onActivity?.({ kind: "tool", name: tc.function.name });
          if (tc.function?.name) slot.name += tc.function.name;
          if (tc.function?.arguments) slot.args += tc.function.arguments;
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      },
    );
    if (!finish) throw new ProviderError("The model stream ended without a finish reason", undefined, true);
    const present = calls.filter(Boolean);
    let stop = STOP[finish] ?? "end";
    // Some servers report "stop" even when the turn carries tool calls.
    if (stop === "end" && present.length) stop = "tool_use";
    const toolCalls: ToolCall[] = present.map((c, i) => ({ id: c.id || `call_${Date.now()}_${i}`, name: c.name, input: parseArgs(c.args) }));
    const rawMessage = {
      role: "assistant",
      content: text || null,
      ...(present.length ? { tool_calls: present.map((c, i) => ({ id: toolCalls[i]!.id, type: "function", function: { name: c.name, arguments: c.args || "{}" } })) } : {}),
    };
    return { message: { role: "assistant", text, toolCalls, raw: { wire: "openai", content: rawMessage } }, stop, usage, model };
  }
}

/** Unparseable arguments become a marker the tool layer turns into an error result for the model. */
function parseArgs(args: string): Record<string, unknown> {
  if (!args.trim()) return {};
  try {
    const v = JSON.parse(args) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { __invalid_json: args };
  } catch {
    return { __invalid_json: args };
  }
}
