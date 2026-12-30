import type { Profile } from "../model/profile.ts";
import type { Provider } from "../types.ts";
import { AnthropicProvider } from "./anthropic.ts";
import { GoogleProvider } from "./google.ts";
import { OpenAiProvider } from "./openai.ts";
import { ResponsesProvider } from "./responses.ts";

export interface ProviderOptions {
  baseUrl?: string;
  apiKey?: string;
  /** For a signed-in account: returns a fresh access token before each call. */
  token?: () => Promise<string>;
}

export function createProvider(model: string, profile: Profile, opts: ProviderOptions = {}): Provider {
  const needUrl = () => {
    if (!opts.baseUrl) throw new Error("This provider has no API address. Pass --base-url.");
    return opts.baseUrl;
  };
  switch (profile.wire) {
    case "anthropic":
      return new AnthropicProvider(model, profile, { baseUrl: opts.baseUrl, apiKey: opts.apiKey, token: opts.token });
    case "openai":
      return new OpenAiProvider(model, profile, { baseUrl: needUrl(), apiKey: opts.apiKey });
    case "responses":
      return new ResponsesProvider(model, profile, { baseUrl: needUrl(), token: opts.token ?? opts.apiKey, planUsage: opts.token !== undefined });
    case "google":
      return new GoogleProvider(model, profile, { baseUrl: needUrl(), apiKey: opts.apiKey });
  }
}
