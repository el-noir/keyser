// OpenAI-compatible chat completions over fetch. Covers OpenAI, OpenRouter, vLLM, Ollama and similar servers.
import type { Profile } from "../model/profile.ts";
import { type AssistantMessage, type CompleteOptions, type Message, type ModelRequest, type ModelResponse, type Provider, ProviderError, type StopReason, type ToolCall, type Usage, zeroUsage } from "../types.ts";
import { cutShort, refusalIn, trouble } from "./errors.ts";
import { isLocal, streamSse } from "./http.ts";
import { argsToSend, parseArgs, tokens } from "./parts.ts";
import { NoRoom, type Room, roomOn } from "./room.ts";
import { Written } from "./written.ts";

type WireMessage = Record<string, unknown>;

/**
 * What happens to the thoughts a model wrote before its earlier messages. "back": they are sent along, or a model that
 * calls one tool after another begins to think anew at every step and loses its thread. "each": every message of the
 * model has to have some, if only empty ones. "none": this server does not take them.
 */
type Thoughts = "back" | "each" | "none";

/** The parts OpenRouter sends say all that the plain text says, and more, so they go alone where both came. */
function thoughtsOf(m: AssistantMessage, from: string, way: Thoughts): WireMessage {
  const own = m.raw?.thoughts?.from === from ? m.raw.thoughts.fields : {};
  const { reasoning_details: parts, ...plain } = own;
  if (way === "none") return {};
  if (way === "each") return { ...(parts ? { reasoning_details: parts } : {}), reasoning_content: own.reasoning_content ?? own.reasoning ?? "" };
  return parts ? { reasoning_details: parts } : plain;
}

export function toOpenAiMessages(system: string, messages: Message[], from = "", thoughts: Thoughts = "none"): WireMessage[] {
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
      out.push({ ...(m.raw.content as WireMessage), ...thoughtsOf(m, from, thoughts) });
    } else {
      out.push({
        role: "assistant",
        // Null is only allowed beside tool calls.
        content: m.text || (m.toolCalls.length ? null : ""),
        ...(m.toolCalls.length
          ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input) } })) }
          : {}),
        ...thoughtsOf(m, from, thoughts),
      });
    }
  }
  return out;
}

export function buildOpenAiBody(model: string, profile: Profile, req: ModelRequest, from?: string, thoughts?: Thoughts): Record<string, unknown> {
  const o = profile.openai ?? {};
  return {
    model,
    messages: toOpenAiMessages(req.system, req.messages, from, thoughts),
    tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } })),
    stream: true,
    stream_options: { include_usage: true },
    [o.maxTokensParam ?? "max_tokens"]: profile.maxOutputTokens,
    ...(profile.effort ? { reasoning_effort: profile.effort } : {}),
    ...(o.extraBody ?? {}),
  };
}

/** A picture counts for about as much as a page of text, however long the letters are that carry it. */
const sizeOf = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === "string" && v.startsWith("data:image/") ? "x".repeat(4000) : v)).length;

const STOP: Record<string, StopReason> = { stop: "end", tool_calls: "tool_use", function_call: "tool_use", length: "max_tokens", content_filter: "refusal" };

/** Tokens that must be left for the work itself. */
const LEAST = 3000;
/** Tokens for each letter of plain English, which is what Keyser's own instructions are. Other text can take three times as many. */
const ENGLISH = 0.28;
/** How often a server is asked how much fits while it gives no answer. One that is still loading its model answers later. */
const ASKS = 3;

/** Ways some servers say, in the place of a reason to stop, that the answer broke off. */
const BROKE_OFF = /error|abort|insufficient_system_resource/;

interface Chunk {
  model?: string;
  choices?: { delta?: { content?: unknown; reasoning?: unknown; reasoning_content?: unknown; reasoning_details?: Record<string, unknown>[] | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] | null }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } | null } | null;
  error?: unknown;
}

/** Most servers send a piece of text as it is. Some send a list of parts, thoughts among them. */
const textIn = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((p: { type?: string; text?: unknown } | null) => (p?.type === "text" && typeof p.text === "string" ? p.text : "")).join("") : "");

type Detail = Record<string, unknown>;

/** Puts together the parts in which OpenRouter sends thoughts. Some are signed, so each has to go back as it was. */
function addDetails(all: Detail[], pieces: Detail[]): void {
  for (const piece of pieces) {
    const open = all.at(-1);
    if (!open || open.index !== piece.index || open.type !== piece.type || piece.type === "reasoning.encrypted" || (piece.id && open.id && piece.id !== open.id)) {
      all.push({ ...piece });
      continue;
    }
    for (const [key, value] of Object.entries(piece)) {
      if (value === null || value === undefined) continue;
      open[key] = ["text", "summary", "data"].includes(key) && typeof open[key] === "string" ? `${open[key] as string}${value as string}` : value;
    }
  }
}

export class OpenAiProvider implements Provider {
  private thoughts: Thoughts = "back";
  private room?: Room;
  private asked = 0;
  private askedAt = 0;
  /** Tokens for each letter of the conversation, as the last answer had it. */
  private perLetter = ENGLISH;

  constructor(private model: string, private profile: Profile, private opts: { baseUrl: string; apiKey?: string; secondMs?: number }) {}

  /** A model has a size of its own as well, whatever the server was told. */
  private given = (room: Room) => Math.min(room.tokens, this.profile.contextWindow ?? Infinity);

  /** Holds a request to what a server on the person's own network has room for. Returns how many letters it has. */
  private async fit(body: Record<string, any>, signal?: AbortSignal): Promise<{ own: number; rest: number }> {
    const sizes = { own: sizeOf([body.messages[0], body.tools]), rest: sizeOf(body.messages.slice(1)) };
    const { baseUrl, apiKey } = this.opts;
    if (!isLocal(new URL(baseUrl).hostname)) return sizes;
    // Asked again now and then: the server may have been started anew with more room, or with less.
    if (Date.now() - this.askedAt > 60_000 && this.asked < ASKS) {
      const room = await roomOn(baseUrl, this.model, apiKey, signal);
      this.askedAt = Date.now();
      if (room) this.room = room;
      else this.asked++;
    }
    if (!this.room) return sizes;
    const { more } = this.room;
    const given = this.given(this.room);
    const needed = Math.ceil(sizes.own * ENGLISH);
    if (needed + LEAST > given) {
      // The person may change it before the next try.
      this.askedAt = 0;
      throw new NoRoom(`The server lets ${this.model} read ${given.toLocaleString("en")} tokens at once. Keyser's own instructions take about ${needed.toLocaleString("en")} of them, which leaves too little to work with. ${more}`);
    }
    // A little is kept back, as the count is a guess.
    const left = Math.floor(given - (needed + sizes.rest * this.perLetter) * 1.03);
    if (left < LEAST / 2) {
      // What was learned came from what is now too long, and may not hold for the summary that takes its place.
      this.perLetter = ENGLISH;
      this.askedAt = 0;
      throw new ProviderError(`The conversation is longer than the context window of ${given.toLocaleString("en")} tokens. ${more}`);
    }
    const limit = this.profile.openai?.maxTokensParam ?? "max_tokens";
    body[limit] = Math.min(body[limit], left);
    return sizes;
  }

  /**
   * Servers differ in whether they take a model's thoughts back, and each says so in its own words. When one refuses
   * over them, the other ways are tried in turn, and the one that works is kept.
   */
  async complete(req: ModelRequest, opts: CompleteOptions): Promise<ModelResponse> {
    let refused: unknown;
    for (const way of new Set<Thoughts>([this.thoughts, "none", "each", "back"])) {
      try {
        const answer = await this.send(req, opts, way);
        this.thoughts = way;
        return answer;
      } catch (e) {
        refused ??= e;
        if (!(e instanceof ProviderError) || (e.status !== 400 && e.status !== 422) || !/reasoning(?!_effort)|thinking/i.test(e.message) || !req.messages.some((m) => m.role === "assistant")) throw e;
      }
    }
    throw refused;
  }

  private async send(req: ModelRequest, opts: CompleteOptions, way: Thoughts): Promise<ModelResponse> {
    const from = `${this.opts.baseUrl} ${this.model}`;
    const thought: Record<string, unknown> = {};
    let text = "";
    let finish: string | undefined;
    let model = this.model;
    let usage: Usage = zeroUsage();
    const calls: { index?: number; id: string; name: string; args: string }[] = [];
    const written = isLocal(new URL(this.opts.baseUrl).hostname) && req.tools.length ? new Written(req.tools.map((t) => t.name), (call) => req.messages.some((m) => (m.role === "user" ? m.text.includes(call) : m.role === "tool" && m.results.some((r) => r.output.includes(call))))) : undefined;
    let found: ReturnType<Written["calls"]>;
    let shown = 0;
    const show = (upTo: number) => {
      if (upTo > shown) opts.onText?.(text.slice(shown, upTo));
      else if (upTo < text.length) opts.onActivity?.({ kind: "tool", name: "" });
      shown = Math.max(shown, upTo);
    };
    const body = buildOpenAiBody(this.model, this.profile, req, from, way);
    const sizes = await this.fit(body, opts.signal);
    const done = await streamSse(
      {
        url: `${this.opts.baseUrl.replace(/\/$/, "")}/chat/completions`,
        headers: this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {},
        body,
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
        for (const name of ["reasoning_content", "reasoning"] as const) {
          const piece = choice.delta?.[name];
          if (typeof piece === "string" && piece) thought[name] = `${(thought[name] as string | undefined) ?? ""}${piece}`;
        }
        if (choice.delta?.reasoning_details?.length) addDetails((thought.reasoning_details ??= []) as Detail[], choice.delta.reasoning_details);
        const said = textIn(choice.delta?.content);
        if (said) {
          text += said;
          show(written?.sayable(text, shown) ?? text.length);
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
    ).finally(() => {
      if (!calls.length && (STOP[finish ?? "stop"] ?? "end") === "end") found = written?.calls(text);
      show(found?.text.length ?? text.length);
    });
    // A few servers end with their last word and no reason.
    if (!finish && !(done && (text || calls.length))) throw cutShort();
    let stop = STOP[finish ?? "stop"] ?? "end";
    text = found?.text ?? text;
    calls.push(...(found?.calls ?? []).map((call) => ({ id: "", ...call })));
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
    const read = usage.input + usage.cacheRead;
    // A few words say too little about it.
    if (read && sizes.rest > 4000) this.perLetter = Math.min(1.5, Math.max(0.15, (read - sizes.own * ENGLISH) / sizes.rest));
    return { message: { role: "assistant", text, toolCalls, raw: { wire: "openai", content: rawMessage, ...(Object.keys(thought).length ? { thoughts: { from, fields: thought } } : {}) } }, stop, usage, model, ...(this.room ? { window: this.given(this.room) } : {}) };
  }
}
