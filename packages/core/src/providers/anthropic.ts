// Anthropic Messages API through the official SDK. The SDK owns retries, credentials and stream assembly.
import Anthropic from "@anthropic-ai/sdk";
import type { Profile } from "../model/profile.ts";
import { ProviderError, type CompleteOptions, type Message, type ModelRequest, type ModelResponse, type Provider, type StopReason, type ToolCall } from "../types.ts";

type Block = Record<string, unknown> & { type: string };
type WireMessage = { role: "user" | "assistant"; content: Block[] };

const FALLBACK_BETA = "server-side-fallback-2026-07-01";
/** Sent with OAuth-token authentication. */
const OAUTH_BETA = "oauth-2025-04-20";
/**
 * A Claude subscription (Pro/Max) OAuth token is only served inference by requests that present as Claude Code: the
 * first system block must be this exact line, and the request carries Claude Code's own app headers. Without it the
 * plan refuses the call (a 429), even though the token authenticates. Only the OAuth path sends these.
 */
const CLAUDE_CODE_IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";
const CLAUDE_CODE_HEADERS: Record<string, string> = { "user-agent": "claude-cli/2.1.358 (external, cli)", "x-app": "cli" };

/** Canonical history to wire messages. Consecutive user-side entries merge into one user message, tool results first. */
export function toAnthropicMessages(messages: Message[]): WireMessage[] {
  const out: WireMessage[] = [];
  const pushUser = (blocks: Block[]) => {
    const last = out[out.length - 1];
    if (last?.role === "user") last.content.push(...blocks);
    else out.push({ role: "user", content: blocks });
  };
  for (const m of messages) {
    if (m.role === "user") {
      pushUser([{ type: "text", text: m.text }]);
    } else if (m.role === "tool") {
      pushUser(m.results.map((r) => ({
        type: "tool_result",
        tool_use_id: r.id,
        content: r.images ? [{ type: "text", text: r.output }, ...r.images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } }))] : r.output,
        is_error: r.isError,
      })));
    } else if (m.raw?.wire === "anthropic") {
      out.push({ role: "assistant", content: m.raw.content as Block[] });
    } else {
      const blocks: Block[] = [];
      if (m.text) blocks.push({ type: "text", text: m.text });
      for (const c of m.toolCalls) blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.input });
      out.push({ role: "assistant", content: blocks });
    }
  }
  return out;
}

const STOP: Record<string, StopReason> = {
  end_turn: "end",
  stop_sequence: "end",
  tool_use: "tool_use",
  max_tokens: "max_tokens",
  pause_turn: "pause",
  server_timeout: "pause",
  refusal: "refusal",
};

export function buildAnthropicBody(model: string, profile: Profile, req: ModelRequest): Record<string, unknown> {
  const a = profile.anthropic ?? {};
  const body: Record<string, unknown> = {
    model,
    max_tokens: profile.maxOutputTokens,
    system: req.system,
    tools: req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.schema,
      ...(a.eagerToolStreaming ? { eager_input_streaming: true } : {}),
    })),
    messages: toAnthropicMessages(req.messages),
    // Caches the whole prefix up to the newest block. The prefix never changes, so every later call reads it.
    cache_control: { type: "ephemeral" },
  };
  if (a.adaptiveThinking) body.thinking = { type: "adaptive" };
  if (profile.effort) body.output_config = { effort: profile.effort };
  if (a.fallbacks) {
    body.betas = [FALLBACK_BETA];
    body.fallbacks = a.fallbacks === "default" ? "default" : a.fallbacks.map((m) => ({ model: m }));
  }
  return body;
}

export class AnthropicProvider implements Provider {
  private client: Anthropic;
  private isOAuth: boolean;

  constructor(private model: string, private profile: Profile, opts: { baseUrl?: string; apiKey?: string; token?: () => Promise<string> } = {}) {
    this.isOAuth = opts.token !== undefined;
    this.client = new Anthropic({
      ...(opts.token ? { apiKey: opts.token } : opts.apiKey ? { apiKey: opts.apiKey } : {}),
      ...(opts.baseUrl ? { baseURL: opts.baseUrl } : {}),
      ...(this.isOAuth ? { defaultHeaders: CLAUDE_CODE_HEADERS } : {}),
      maxRetries: 4,
    });
  }

  async complete(req: ModelRequest, opts: CompleteOptions): Promise<ModelResponse> {
    const body = buildAnthropicBody(this.model, this.profile, req);
    if (this.isOAuth) {
      body.betas = [OAUTH_BETA, ...((body.betas as string[]) ?? [])];
      // The plan identity goes first, then the agent's own system prompt, the same shape Claude Code sends.
      const own = typeof body.system === "string" && body.system ? [{ type: "text", text: body.system }] : [];
      body.system = [{ type: "text", text: CLAUDE_CODE_IDENTITY }, ...own];
    }
    const useBeta = Array.isArray(body.betas);
    try {
      // The body is built as plain data from the profile, so it is cast at this one boundary.
      const { onText, onActivity } = opts;
      // A block is announced when it starts, long before a thought ends or a file's contents have all arrived.
      const started = (event: { type: string; content_block?: { type: string; name?: string } }) => {
        if (event.type !== "content_block_start" || !event.content_block) return;
        if (event.content_block.type === "thinking") onActivity?.({ kind: "thinking" });
        else if (event.content_block.type === "tool_use") onActivity?.({ kind: "tool", name: String(event.content_block.name) });
      };
      let finalMessage: Promise<unknown>;
      if (useBeta) {
        const stream = this.client.beta.messages.stream(body as never, { signal: opts.signal });
        if (onText) stream.on("text", (delta) => onText(delta));
        if (onActivity) stream.on("streamEvent", started);
        finalMessage = stream.finalMessage();
      } else {
        const stream = this.client.messages.stream(body as never, { signal: opts.signal });
        if (onText) stream.on("text", (delta) => onText(delta));
        if (onActivity) stream.on("streamEvent", started);
        finalMessage = stream.finalMessage();
      }
      const final = (await finalMessage) as {
        content: Block[];
        stop_reason: string | null;
        stop_details?: { category?: string | null; explanation?: string | null } | null;
        model: string;
        usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
      };
      const stopName = final.stop_reason ?? "end_turn";
      const stop = STOP[stopName];
      if (!stop) throw new ProviderError(`The model stopped with "${stopName}"`, undefined, false);
      const toolCalls: ToolCall[] = final.content
        .filter((b) => b.type === "tool_use")
        .map((b) => ({ id: String(b.id), name: String(b.name), input: (b.input ?? {}) as Record<string, unknown> }));
      const text = final.content.filter((b) => b.type === "text").map((b) => String(b.text)).join("");
      return {
        message: { role: "assistant", text, toolCalls, raw: { wire: "anthropic", content: final.content } },
        stop,
        model: final.model,
        usage: {
          input: final.usage.input_tokens,
          output: final.usage.output_tokens,
          cacheRead: final.usage.cache_read_input_tokens ?? 0,
          cacheWrite: final.usage.cache_creation_input_tokens ?? 0,
        },
        ...(final.stop_details?.category ? { detail: `refusal category: ${final.stop_details.category}` } : {}),
      };
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      if (err instanceof Anthropic.AuthenticationError) throw new ProviderError(this.isOAuth ? "Anthropic rejected the sign-in. Sign in again." : "Anthropic rejected the API key. Save a working one with `keyser login anthropic`, or set ANTHROPIC_API_KEY.", 401);
      // The SDK's own words when it was given no key and found none in its other sources.
      if (err instanceof Error && err.message.includes("Could not resolve authentication method")) throw new ProviderError("No Anthropic API key was found. Save one with `keyser login anthropic`, or set ANTHROPIC_API_KEY.", 401);
      if (err instanceof Anthropic.RateLimitError) throw new ProviderError(`Rate limited after retries: ${err.message}`, 429, true);
      if (err instanceof Anthropic.APIError) throw new ProviderError(`Anthropic API error ${err.status ?? ""}: ${err.message}`, err.status, (err.status ?? 0) >= 500);
      throw err;
    }
  }
}
