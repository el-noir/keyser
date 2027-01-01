// OpenAI-compatible chat completions over fetch. Covers OpenAI, OpenRouter, vLLM, Ollama and similar servers.
import type { Profile } from "../model/profile.ts";
import { type CompleteOptions, type Message, type ModelRequest, type ModelResponse, type Provider, type StopReason, type ToolCall, type Usage, zeroUsage } from "../types.ts";
import { cutShort, refusalIn, trouble } from "./errors.ts";
import { streamSse } from "./http.ts";
import { argsToSend, parseArgs, tokens } from "./parts.ts";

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
        // Null is only allowed beside tool calls.
        content: m.text || (m.toolCalls.length ? null : ""),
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

/** Ways some servers say, in the place of a reason to stop, that the answer broke off. */
const BROKE_OFF = /error|abort|insufficient_system_resource/;

interface Chunk {
  model?: string;
  choices?: { delta?: { content?: unknown; reasoning?: unknown; reasoning_content?: unknown; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] | null }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } | null } | null;
  error?: unknown;
}

/** Most servers send a piece of text as it is. Some send a list of parts, thoughts among them. */
const textIn = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((p: { type?: string; text?: unknown } | null) => (p?.type === "text" && typeof p.text === "string" ? p.text : "")).join("") : "");

export class OpenAiProvider implements Provider {
  constructor(private model: string, private profile: Profile, private opts: { baseUrl: string; apiKey?: string; secondMs?: number }) {}

  async complete(req: ModelRequest, opts: CompleteOptions): Promise<ModelResponse> {
    let text = "";
    let finish: string | undefined;
    let model = this.model;
    let usage: Usage = zeroUsage();
    const calls: { index?: number; id: string; name: string; args: string }[] = [];
    const done = await streamSse(
      {
        url: `${this.opts.baseUrl.replace(/\/$/, "")}/chat/completions`,
        headers: this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {},
        body: buildOpenAiBody(this.model, this.profile, req),
      },
      { ...opts, secondMs: this.opts.secondMs },
      (data) => {
        const chunk = data as Chunk;
        if (chunk.error) throw refusalIn(chunk.error, "Model server error");
        if (chunk.model) model = chunk.model;
        if (chunk.usage) {
          const cached = tokens(chunk.usage.prompt_tokens_details?.cached_tokens);
          usage = { input: tokens(tokens(chunk.usage.prompt_tokens) - cached), output: tokens(chunk.usage.completion_tokens), cacheRead: cached, cacheWrite: 0 };
        }
        const choice = chunk.choices?.[0];
        if (!choice) return;
        const said = textIn(choice.delta?.content);
        if (said) {
          text += said;
          opts.onText?.(said);
        } else if (choice.delta?.reasoning_content || choice.delta?.reasoning) opts.onActivity?.({ kind: "thinking" });
        for (const tc of choice.delta?.tool_calls ?? []) {
          // A piece belongs to the call with its index. Some servers leave the index out, or give every call the same
          // one; then a new id together with a name is a new call.
          let slot = tc.index === undefined ? calls.at(-1) : calls.findLast((c) => c.index === tc.index);
          if (!slot || (tc.id && slot.id && tc.id !== slot.id && tc.function?.name && slot.name)) calls.push((slot = { ...(tc.index !== undefined ? { index: tc.index } : {}), id: "", name: "", args: "" }));
          if (tc.id) slot.id ||= tc.id;
          if (tc.function?.name && !slot.name) opts.onActivity?.({ kind: "tool", name: tc.function.name });
          if (tc.function?.name && tc.function.name !== slot.name) slot.name += tc.function.name;
          if (tc.function?.arguments) slot.args += tc.function.arguments;
        }
        if (choice.finish_reason) {
          finish = choice.finish_reason;
          if (BROKE_OFF.test(finish)) throw trouble("busy", `The provider broke off the answer (${finish})`, { why: "The provider broke off the answer." });
          return "complete";
        }
        return said || calls.length ? "writing" : undefined;
      },
    );
    // A few servers end with their last word and no reason.
    if (!finish && !(done && (text || calls.length))) throw cutShort();
    let stop = STOP[finish ?? "stop"] ?? "end";
    // Some servers report "stop" even when the turn carries tool calls.
    if (stop === "end" && calls.length) stop = "tool_use";
    const ids = new Set<string>();
    const toolCalls: ToolCall[] = calls.map((c, i) => {
      // Every call is answered by its id, so two calls cannot share one.
      const id = c.id && !ids.has(c.id) ? c.id : `call_${Date.now()}_${i}`;
      ids.add(id);
      return { id, name: c.name, input: parseArgs(c.args) };
    });
    const rawMessage = {
      role: "assistant",
      content: text || (calls.length ? null : ""),
      ...(calls.length ? { tool_calls: calls.map((c, i) => ({ id: toolCalls[i]!.id, type: "function", function: { name: c.name, arguments: argsToSend(c.args) } })) } : {}),
    };
    return { message: { role: "assistant", text, toolCalls, raw: { wire: "openai", content: rawMessage } }, stop, usage, model };
  }
}
