import type { Profile } from "../profile.ts";
import type { Provider } from "../types.ts";
import { AnthropicProvider } from "./anthropic.ts";
import { GoogleProvider } from "./google.ts";
import { OpenAiProvider } from "./openai.ts";

export interface ProviderOptions {
  baseUrl?: string;
  apiKey?: string;
  env?: Record<string, string | undefined>;
}

export function createProvider(model: string, profile: Profile, opts: ProviderOptions = {}): Provider {
  const env = opts.env ?? process.env;
  switch (profile.wire) {
    case "anthropic":
      return new AnthropicProvider(model, profile, { baseUrl: opts.baseUrl, apiKey: opts.apiKey });
    case "openai":
      return new OpenAiProvider(model, profile, {
        baseUrl: opts.baseUrl ?? env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
        apiKey: opts.apiKey ?? env.OPENAI_API_KEY,
      });
    case "google":
      return new GoogleProvider(model, profile, {
        baseUrl: opts.baseUrl ?? env.GEMINI_BASE_URL ?? "https://generativelanguage.googleapis.com/v1beta",
        apiKey: opts.apiKey ?? env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY,
      });
  }
}
