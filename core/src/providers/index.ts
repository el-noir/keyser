import type { Profile } from "../profile.ts";
import type { Provider } from "../types.ts";
import { AnthropicProvider } from "./anthropic.ts";
import { GoogleProvider } from "./google.ts";
import { OpenAiProvider } from "./openai.ts";

export interface ProviderOptions {
  baseUrl?: string;
  apiKey?: string;
}

export function createProvider(model: string, profile: Profile, opts: ProviderOptions = {}): Provider {
  const needUrl = () => {
    if (!opts.baseUrl) throw new Error("This provider has no API address. Pass --base-url.");
    return opts.baseUrl;
  };
  switch (profile.wire) {
    case "anthropic":
      return new AnthropicProvider(model, profile, { baseUrl: opts.baseUrl, apiKey: opts.apiKey });
    case "openai":
      return new OpenAiProvider(model, profile, { baseUrl: needUrl(), apiKey: opts.apiKey });
    case "google":
      return new GoogleProvider(model, profile, { baseUrl: needUrl(), apiKey: opts.apiKey });
  }
}
