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
}

export interface AssistantMessage {
  role: "assistant";
  text: string;
  toolCalls: ToolCall[];
  /** The provider's own content for this turn, replayed unchanged to the same wire (thinking blocks, signatures). */
  raw?: { wire: Wire; content: unknown };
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
}

/** What the model is doing before there is anything to show: reasoning, or writing a tool call that has not arrived yet. */
export type Activity = { kind: "waiting" } | { kind: "thinking" } | { kind: "tool"; name: string };

export interface CompleteOptions {
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  /** Called as the reply takes shape, so a screen need not sit silent through a long thought or a large file. */
  onActivity?: (activity: Activity) => void;
}

export interface Provider {
  complete(req: ModelRequest, opts: CompleteOptions): Promise<ModelResponse>;
}

/** A provider failure that will not get better by retrying the same request. */
export class ProviderError extends Error {
  constructor(message: string, readonly status?: number, readonly retryable = false) {
    super(message);
    this.name = "ProviderError";
  }
}
