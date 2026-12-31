// OpenAI Responses API over fetch. Used with an API key, or with a ChatGPT sign-in where the user's plan pays.
import type { Profile } from "../model/profile.ts";
import { ProviderError, type CompleteOptions, type Message, type ModelRequest, type ModelResponse, type Provider, type StopReason, type ToolCall, type Usage, zeroUsage } from "../types.ts";
import { streamSse } from "./http.ts";

type Item = Record<string, unknown>;

export function toResponsesInput(messages: Message[]): Item[] {
  const out: Item[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.text });
    } else if (m.role === "tool") {
      for (const r of m.results) out.push({ type: "function_call_output", call_id: r.id, output: r.isError ? `ERROR: ${r.output}` : r.output });
      // A function output carries text only, so pictures follow in a user message.
      const images = m.results.flatMap((r) => r.images ?? []);
      if (images.length) out.push({ role: "user", content: [{ type: "input_text", text: "The pictures returned by the tool calls above:" }, ...images.map((i) => ({ type: "input_image", image_url: `data:${i.mime};base64,${i.data}` }))] });
    } else if (m.raw?.wire === "responses") {
      // The model's own items, reasoning included, go back exactly as they came.
      out.push(...(m.raw.content as Item[]));
    } else {
      if (m.text) out.push({ role: "assistant", content: m.text });
      for (const c of m.toolCalls) out.push({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.input) });
    }
  }
  return out;
}

export interface ResponsesOptions {
  baseUrl: string;
  /** A key, or a function that returns a fresh access token for a signed-in account. */
  token: string | (() => Promise<string>) | undefined;
  /** Plan-paid calls reject an output cap and must not retry a usage limit. */
  planUsage?: boolean;
  backoffMs?: number;
}

export function buildResponsesBody(model: string, profile: Profile, req: ModelRequest, planUsage: boolean): Record<string, unknown> {
  return {
    model,
    // The system prompt travels as instructions; system-role input items are rejected on plan-paid calls.
    instructions: req.system,
    input: toResponsesInput(req.messages),
    tools: req.tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.schema, strict: false })),
    store: false,
    stream: true,
    // Nothing is stored server-side, so reasoning has to come back encrypted to be replayed on the next call.
    include: ["reasoning.encrypted_content"],
    ...(profile.effort ? { reasoning: { effort: profile.effort } } : {}),
    ...(planUsage ? {} : { max_output_tokens: profile.maxOutputTokens }),
  };
}

const PLAN_ERRORS: Record<string, string> = {
  subscription_sharing_usage_limit_exceeded: "Your ChatGPT plan's usage limit for this app is reached. See ChatGPT Settings > Usage, or use an API key instead.",
  subscription_sharing_user_not_eligible: "This ChatGPT account, workspace or policy does not allow plan usage in other apps. Use an API key instead.",
  subscription_sharing_invalid_user: "ChatGPT did not accept the sign-in. Run `keyser login chatgpt` again.",
};

function describe(code: string | undefined, fallback: string): string {
  return (code ? PLAN_ERRORS[code] : undefined) ?? fallback;
}

interface ResponseObject {
  model?: string;
  status?: string;
  output?: Item[];
  usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } };
  error?: { code?: string; message?: string } | null;
  incomplete_details?: { reason?: string } | null;
}

export class ResponsesProvider implements Provider {
  constructor(private model: string, private profile: Profile, private opts: ResponsesOptions) {}

  async complete(req: ModelRequest, opts: CompleteOptions): Promise<ModelResponse> {
    const token = typeof this.opts.token === "function" ? await this.opts.token() : this.opts.token;
    let final: ResponseObject | undefined;
    let kind = "";
    try {
      await streamSse(
        {
          url: `${this.opts.baseUrl.replace(/\/$/, "")}/responses`,
          headers: token ? { authorization: `Bearer ${token}` } : {},
          body: buildResponsesBody(this.model, this.profile, req, this.opts.planUsage ?? false),
          signal: opts.signal,
          backoffMs: this.opts.backoffMs,
          noRetry: this.opts.planUsage ? [429] : undefined,
        },
        (data) => {
          const ev = data as { type?: string; delta?: string; response?: ResponseObject; code?: string; message?: string; item?: { type?: string; name?: string } };
          if (ev.type === "response.output_text.delta" && ev.delta) opts.onText?.(ev.delta);
          else if (ev.type === "response.output_item.added" && ev.item?.type === "reasoning") opts.onActivity?.({ kind: "thinking" });
          else if (ev.type === "response.output_item.added" && ev.item?.type === "function_call" && ev.item.name) opts.onActivity?.({ kind: "tool", name: ev.item.name });
          else if (ev.type === "response.completed" || ev.type === "response.incomplete" || ev.type === "response.failed") {
            final = ev.response;
            kind = ev.type;
          } else if (ev.type === "error") {
            throw new ProviderError(describe(ev.code, `Model server error: ${ev.message ?? ev.code ?? "unknown"}`));
          }
        },
      );
    } catch (err) {
      if (err instanceof ProviderError && err.status) {
        const code = /"code"\s*:\s*"([a-z0-9_]+)"/.exec(err.message)?.[1];
        if (code && PLAN_ERRORS[code]) throw new ProviderError(PLAN_ERRORS[code], err.status, false);
      }
      throw err;
    }
    const done = final as ResponseObject | undefined;
    // Only a completed or incomplete response counts. A stream that just ends is a failure.
    if (!done || kind === "") throw new ProviderError("The model stream ended before the response completed", undefined, true);
    if (kind === "response.failed") throw new ProviderError(describe(done.error?.code, `The model call failed: ${done.error?.message ?? done.error?.code ?? "unknown"}`));

    const output = done.output ?? [];
    const toolCalls: ToolCall[] = [];
    let text = "";
    let refused = false;
    for (const item of output) {
      if (item.type === "function_call") {
        toolCalls.push({ id: String(item.call_id), name: String(item.name), input: parseArgs(String(item.arguments ?? "")) });
      } else if (item.type === "message") {
        for (const part of (item.content as Item[] | undefined) ?? []) {
          if (part.type === "output_text") text += String(part.text ?? "");
          else if (part.type === "refusal") refused = true;
        }
      }
    }
    let stop: StopReason = toolCalls.length ? "tool_use" : "end";
    if (kind === "response.incomplete") {
      if (done.incomplete_details?.reason === "max_output_tokens") stop = "max_tokens";
      else if (done.incomplete_details?.reason === "content_filter") stop = "refusal";
      else throw new ProviderError(`The response was incomplete: ${done.incomplete_details?.reason ?? "unknown reason"}`);
    } else if (refused && !toolCalls.length) {
      stop = "refusal";
    }
    const u = done.usage;
    const cached = u?.input_tokens_details?.cached_tokens ?? 0;
    const usage: Usage = u ? { input: (u.input_tokens ?? 0) - cached, output: u.output_tokens ?? 0, cacheRead: cached, cacheWrite: 0 } : zeroUsage();
    return { message: { role: "assistant", text, toolCalls, raw: { wire: "responses", content: output } }, stop, usage, model: done.model ?? this.model };
  }
}

function parseArgs(args: string): Record<string, unknown> {
  if (!args.trim()) return {};
  try {
    const v = JSON.parse(args) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { __invalid_json: args };
  } catch {
    return { __invalid_json: args };
  }
}
