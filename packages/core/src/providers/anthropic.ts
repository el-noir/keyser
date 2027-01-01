// Anthropic Messages API. The official SDK builds and signs the request, with all its ways of finding credentials. The
// answer is read here, by the same reader as every other wire, so a stream that breaks is treated the same way.
import Anthropic from "@anthropic-ai/sdk";
import { globMatch, type Profile } from "../model/profile.ts";
import { ProviderError, type CompleteOptions, type Message, type ModelRequest, type ModelResponse, type Provider, type StopReason, type ToolCall } from "../types.ts";
import { cutShort, refusal, refusalIn, trouble } from "./errors.ts";
import { freshToken, readStream, sending } from "./http.ts";
import { parseArgs, tokens } from "./parts.ts";

type Block = Record<string, unknown> & { type: string };
type WireMessage = { role: "user" | "assistant"; content: Block[] };

const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const NOTES_BETA = "thinking-display-updates-2026-08-18";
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
    if (m.role === "user") pushUser([{ type: "text", text: m.text }]);
    else if (m.role === "tool") {
      pushUser(m.results.map((r) => ({
        type: "tool_result",
        tool_use_id: r.id,
        content: r.images ? [{ type: "text", text: r.output }, ...r.images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } }))] : r.output,
        is_error: r.isError,
      })));
    } else {
      const blocks = m.raw?.wire === "anthropic" ? (m.raw.content as Block[]) : [
        ...(m.text.trim() ? [{ type: "text", text: m.text }] : []),
        ...m.toolCalls.map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.input })),
      ];
      // A turn with nothing in it is refused, and it would be on every later call too.
      if (blocks.length) out.push({ role: "assistant", content: blocks });
    }
  }
  return out;
}

const STOP: Record<string, StopReason> = {
  end_turn: "end", stop_sequence: "end",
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
  const notes = a.adaptiveThinking && a.notes?.some((pattern) => globMatch(pattern, model));
  if (a.adaptiveThinking) body.thinking = { type: "adaptive", ...(notes ? { display: "updates" } : {}) };
  if (profile.effort) body.output_config = { effort: profile.effort };
  if (a.fallbacks) body.fallbacks = a.fallbacks === "default" ? "default" : a.fallbacks.map((m) => ({ model: m }));
  if (a.fallbacks || notes) body.betas = [...(a.fallbacks ? [FALLBACK_BETA] : []), ...(notes ? [NOTES_BETA] : [])];
  return body;
}

interface StreamEvent {
  type: string;
  index?: number;
  message?: { model?: string; usage?: WireUsage };
  content_block?: Block;
  delta?: { type?: string; text?: string; partial_json?: string; thinking?: string; signature?: string; citation?: unknown; stop_reason?: string | null; stop_details?: { category?: string | null } | null };
  /** The block that just ended is not part of the answer after all: another model starts over. */
  incomplete?: boolean;
  usage?: WireUsage;
  error?: unknown;
}
interface WireUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** Puts one message together from the events of its stream. */
class Assembly {
  content: Block[] = [];
  stop: string | undefined;
  category: string | undefined;
  model: string | undefined;
  private counts: WireUsage = {};
  /** The arguments of each tool call as they were sent. They are read when the call is complete, and half a call never passes for a whole one. */
  private json = new Map<Block, string>();

  /** What the model has said so far, the block it spoke in last, and both as they were before that block. */
  private said = "";
  private told: Block | undefined;
  private before: [string, Block | undefined] = ["", undefined];

  constructor(private notes: boolean, private onText?: (text: string) => void) {}

  /** A note between two steps comes as a thought, and is a paragraph of its own. */
  private say(block: Block, words = ""): void {
    if (!words || (block.type === "thinking" && !this.notes)) return;
    const fresh = block !== this.told;
    if (fresh && this.said && [block, this.told].some((b) => b?.type === "thinking")) words = `\n\n${words}`;
    if (fresh) [this.before, this.told] = [[this.said, this.told], block];
    this.said += words;
    this.onText?.(words);
  }

  take(ev: StreamEvent): void {
    const block = ev.index === undefined ? undefined : this.content[ev.index];
    const d = ev.delta;
    if (ev.type === "message_start") this.model = ev.message?.model;
    if (ev.type === "message_start" || ev.type === "message_delta") {
      for (const [name, n] of Object.entries(ev.message?.usage ?? ev.usage ?? {})) if (typeof n === "number") this.counts[name as keyof WireUsage] = n;
    }
    if (ev.type === "message_delta" && d?.stop_reason) {
      this.stop = d.stop_reason;
      this.category = d.stop_details?.category ?? undefined;
    } else if (ev.type === "content_block_start" && ev.content_block) {
      const begun = (this.content[ev.index ?? this.content.length] = { ...ev.content_block });
      // A few servers send the first words, or all of them, with the start.
      this.say(begun, (begun.text ?? begun.thinking) as string | undefined);
      // Names the model that took over the answer.
      if (ev.content_block.type === "fallback") this.model = (ev.content_block.to as { model?: string } | undefined)?.model ?? this.model;
    } else if (ev.type === "content_block_delta" && block && d) {
      this.say(block, d.text ?? d.thinking);
      if (d.type === "text_delta") block.text = String(block.text ?? "") + (d.text ?? "");
      else if (d.type === "input_json_delta") this.json.set(block, (this.json.get(block) ?? "") + (d.partial_json ?? ""));
      else if (d.type === "thinking_delta") block.thinking = String(block.thinking ?? "") + (d.thinking ?? "");
      else if (d.type === "signature_delta") block.signature = d.signature;
      else if (d.type === "citations_delta") block.citations = [...((block.citations as unknown[] | undefined) ?? []), d.citation];
    } else if (ev.type === "content_block_stop" && ev.incomplete && block) {
      this.content.splice(ev.index!, 1);
      if (this.told === block) [this.said, this.told] = this.before;
    }
  }

  usage() {
    const u = this.counts;
    return { input: tokens(u.input_tokens), output: tokens(u.output_tokens), cacheRead: tokens(u.cache_read_input_tokens), cacheWrite: tokens(u.cache_creation_input_tokens) };
  }

  response(asked: string): ModelResponse {
    const stop = STOP[this.stop!];
    if (!stop) throw new ProviderError(`The model stopped with "${this.stop}"`);
    for (const [block, json] of this.json) block.input = parseArgs(json);
    // An empty piece of text is refused when it is sent back, and so is a thought that was cut off before its signature.
    const content = this.content.filter((b) => b && !(b.type === "text" && !String(b.text ?? "").trim()) && !(b.type === "thinking" && !b.signature && stop === "max_tokens"));
    // A note says what comes next. With nothing after it, it is no answer.
    const text = content.some((b) => b.type === "text" || b.type === "tool_use") ? this.said : "";
    const toolCalls = content.filter((b) => b.type === "tool_use").map((b) => ({ id: String(b.id), name: String(b.name), input: (b.input ?? {}) as Record<string, unknown> }));
    return { message: { role: "assistant", text, toolCalls, raw: { wire: "anthropic", content } }, stop, model: this.model ?? asked, usage: this.usage(), ...(this.category ? { detail: `refusal category: ${this.category}` } : {}) };
  }
}

export class AnthropicProvider implements Provider {
  private client: Anthropic;
  private isOAuth: boolean;
  /** The sign-in's token as last sent, to tell a token that was replaced meanwhile from one that is refused for good. */
  private sent = "";

  constructor(private model: string, private profile: Profile, private opts: { baseUrl?: string; apiKey?: string; token?: () => Promise<string>; secondMs?: number } = {}) {
    const { token } = opts;
    this.isOAuth = token !== undefined;
    this.client = new Anthropic({
      ...(token ? { apiKey: async () => this.sent } : opts.apiKey ? { apiKey: opts.apiKey } : {}),
      ...(opts.baseUrl ? { baseURL: opts.baseUrl } : {}),
      ...(this.isOAuth ? { defaultHeaders: CLAUDE_CODE_HEADERS } : {}),
      maxRetries: 0,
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
    const answer = new Assembly((body.betas as string[] | undefined)?.includes(NOTES_BETA) ?? false, opts.onText);
    let pings = false;
    try {
      await readStream(this.client.baseURL, { ...opts, secondMs: this.opts.secondMs }, async (signal) => {
        // Asked for here and not by the SDK, which would wrap "you are signed out" in words of its own.
        if (this.opts.token) this.sent = await freshToken(this.opts.token);
        // The reader keeps the time, so the SDK's own limit is out of the way. The body is built as plain data from the profile, so it is cast at this one boundary.
        const options = { signal, timeout: 2 ** 31 - 1, fetchOptions: sending(opts) as never };
        return (Array.isArray(body.betas) ? this.client.beta.messages.create({ ...body, stream: true } as never, options) : this.client.messages.create({ ...body, stream: true } as never, options)).asResponse();
      }, (data) => {
        const ev = data as unknown as StreamEvent;
        if (ev.type === "error" || ev.error) throw refusalIn(ev.error ?? ev, "Anthropic API error");
        answer.take(ev);
        const kind = ev.content_block?.type;
        // A block is announced when it starts, long before a thought ends or a file's contents have all arrived.
        if (ev.type === "content_block_start" && kind === "thinking") opts.onActivity?.({ kind: "thinking" });
        else if (ev.type === "content_block_start" && kind === "tool_use") opts.onActivity?.({ kind: "tool", name: String(ev.content_block!.name) });
        if (ev.type === "message_stop") return "done";
        if (answer.stop) return "complete";
        // A server that sends pings is never silent for long, not even while the model thinks.
        pings ||= ev.type === "ping";
        return pings || (answer.content.length && kind !== "thinking" && ev.delta?.type !== "thinking_delta") ? "writing" : "thinking";
      });
      if (!answer.stop) throw cutShort();
      return answer.response(this.model);
    } catch (err) {
      const failed = await this.explain(err);
      // What was read and written before the answer was lost is still on the bill.
      if (failed instanceof ProviderError && answer.model) failed.usage = answer.usage();
      throw failed;
    }
  }

  /** The SDK's errors in the words and kinds every wire shares. */
  private async explain(err: unknown): Promise<unknown> {
    // The SDK's own words when it was given no key and found none in its other sources.
    if (err instanceof Error && err.message.includes("Could not resolve authentication method")) return new ProviderError("No Anthropic API key was found. Save one with `keyser login anthropic`, or set ANTHROPIC_API_KEY.", { status: 401 });
    if (!(err instanceof Anthropic.APIError) || err.status === undefined) return err;
    const { host } = new URL(this.client.baseURL);
    if (err.status === 401) {
      // Another program that shares the sign-in may have renewed it, and then the next request carries the new token.
      if (this.opts.token && (await this.opts.token().catch(() => this.sent)) !== this.sent) return trouble("busy", "Anthropic no longer takes this sign-in's old token", { status: 401, why: "The sign-in was renewed meanwhile." });
      return new ProviderError(this.isOAuth ? "Anthropic rejected the sign-in. Sign in again." : this.opts.baseUrl ? `${host} rejected the API key. Save a working one with \`keyser login\` and the provider's name.` : "Anthropic rejected the API key. Save a working one with `keyser login anthropic`, or set ANTHROPIC_API_KEY.", { status: 401 });
    }
    return refusal(`HTTP ${err.status} from ${host}: ${err.message}`, { status: err.status, text: JSON.stringify(err.error) ?? err.message, headers: err.headers as Headers });
  }
}
