// Shared types. The conversation is append-only: nothing here is ever rewritten after it is sent.

export type Wire = "anthropic" | "openai" | "responses" | "google";
export const WIRES: Wire[] = ["anthropic", "openai", "responses", "google"];

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

/** A picture a tool returned, base64-encoded, for models that can see. */
export interface ImagePart {
  mime: string;
  data: string;
}

export interface ToolResult {
  id: string;
  name: string;
  output: string;
  isError: boolean;
  images?: ImagePart[];
  /** Pictures kept for the person to look at, when the model cannot see them and so is not sent them. */
  shown?: ImagePart[];
}

export interface UserMessage {
  role: "user";
  text: string;
  /** What the person wrote, where `text` holds more than that. Notes the agent's own program writes for the model have none. */
  typed?: string;
  /** Set when it was typed while the agent was at work, so it belongs to the message before it. */
  during?: boolean;
  /** The start of `text` that holds for the whole conversation: the project's instructions and what was remembered. */
  rules?: string;
}

export interface AssistantMessage {
  role: "assistant";
  text: string;
  toolCalls: ToolCall[];
  /** The provider's own content for this turn, replayed unchanged to the same wire (thinking blocks, signatures). */
  raw?: {
    wire: Wire;
    content: unknown;
    /** What the model thought before this message, under the names its server uses, and the server and model it is for. Another one may refuse it. */
    thoughts?: { from: string; fields: Record<string, unknown> };
  };
}

export interface ToolMessage {
  role: "tool";
  results: ToolResult[];
}

export type Message = UserMessage | AssistantMessage | ToolMessage;

export type StopReason = "end" | "tool_use" | "max_tokens" | "pause" | "refusal";

export interface Usage {
  /** Input tokens billed at the full rate (not read from or written to the cache). */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const zeroUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
  };
}

export interface JsonSchema {
  type: "object";
  properties: Record<string, { type: "string" | "integer" | "boolean"; description?: string }>;
  required: string[];
  additionalProperties: false;
}

export interface ToolSpec {
  name: string;
  description: string;
  schema: JsonSchema;
}

export interface ModelRequest {
  system: string;
  tools: ToolSpec[];
  messages: Message[];
}

export interface ModelResponse {
  message: AssistantMessage;
  stop: StopReason;
  usage: Usage;
  /** The model that actually answered, as the provider reports it. */
  model: string;
  /** Provider detail worth keeping in the trace, such as a refusal category. */
  detail?: string;
  /** How many tokens the server lets the model read at once, where the server was asked. */
  window?: number;
}

/** What the model is doing before there is anything to show: reasoning, or writing a tool call that has not arrived yet. */
export type Activity = { kind: "waiting" } | { kind: "thinking" } | { kind: "tool"; name: string };

export interface CompleteOptions {
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  /** Called as the reply takes shape, so a screen need not sit silent through a long thought or a large file. */
  onActivity?: (activity: Activity) => void;
  /** Use a new connection. Set when the last try failed: the old one may be dead without either end knowing. */
  fresh?: boolean;
  /** How many times the usual silence to put up with. Raised after a silence, in case the model was slow and not gone. */
  slack?: number;
}

/** One call is one request. Asking again when it fails is the loop's business; see loop/ask.ts. */
export interface Provider {
  complete(req: ModelRequest, opts: CompleteOptions): Promise<ModelResponse>;
}

/**
 * What went wrong with a request that is worth sending again:
 *   network      no connection, or one that dropped
 *   certificate  something other than the provider answered, as on a Wi-Fi that wants a sign-in first
 *   silent       the connection is there and nothing comes over it
 *   busy         the provider says it is overloaded or down
 *   limit        the provider says to slow down
 *   server       the provider failed on this request, which may be the request's own fault
 *   damaged      the answer came and could not be read
 */
export type Trouble = "network" | "certificate" | "silent" | "busy" | "limit" | "server" | "damaged";

/** A provider failure. Without `trouble` it will not get better by sending the same request again. */
export class ProviderError extends Error {
  readonly status?: number;
  readonly trouble?: Trouble;
  /** What happened in one plain sentence, for the person who waits. */
  readonly why: string;
  /** How long the provider asked to wait. */
  readonly waitMs?: number;
  /** What the lost answer used, where the provider had said so before it was lost. */
  usage?: Usage;

  constructor(message: string, more: { status?: number; trouble?: Trouble; why?: string; waitMs?: number } = {}) {
    super(message);
    this.name = "ProviderError";
    this.status = more.status;
    this.trouble = more.trouble;
    this.why = more.why ?? "The model call failed.";
    this.waitMs = more.waitMs;
  }
}
