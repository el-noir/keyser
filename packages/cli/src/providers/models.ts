import { effortLevels, loadBuiltinProfiles } from "@agent-harness/core/model/profile.ts";
import { CLAUDE_CODE, CLAUDE_CODE_EFFORTS, isClaudeCode } from "./claudecode.ts";
// Asks a provider which models it serves. Used by `keyser models`, `keyser setup` and `keyser doctor`.
import { tokenFor } from "./auth.ts";
import { loadProviders, resolveModel, type Credentials, type ProviderEntry } from "@agent-harness/core/providers/registry.ts";
import { UsageError } from "../io/usage.ts";

const ANTHROPIC_URL = "https://api.anthropic.com";

/** The model ids a provider lists, sorted. Throws with the provider's own message when the request fails. */
export async function listModels(entry: ProviderEntry, creds: Credentials, timeoutMs = 15_000): Promise<string[]> {
  const base = (creds.baseUrl ?? (entry.wire === "anthropic" ? ANTHROPIC_URL : "")).replace(/\/+$/, "");
  if (!base) throw new Error("This provider has no API address.");
  const token = tokenFor(creds);
  const key = token ? await token() : creds.apiKey;
  let url = `${base}/models`;
  let headers: Record<string, string> = key ? { authorization: `Bearer ${key}` } : {};
  if (entry.wire === "anthropic") {
    url = `${base.replace(/\/v1$/, "")}/v1/models?limit=1000`;
    headers = {
      "anthropic-version": "2023-06-01",
      ...(key ? (token ? { authorization: `Bearer ${key}` } : { "x-api-key": key }) : {}),
    };
  } else if (entry.wire === "google") {
    url = `${base}/models?pageSize=1000`;
    headers = key ? { "x-goog-api-key": key } : {};
  }
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}: ${text.slice(0, 200).replace(/\s+/g, " ")}`);
  const body = JSON.parse(text) as { data?: { id?: string }[]; models?: { name?: string }[] };
  const ids = body.data ? body.data.map((m) => m.id) : (body.models ?? []).map((m) => m.name?.replace(/^models\//, ""));
  return ids.filter((id): id is string => Boolean(id)).sort();
}

/** Stops a default model from being saved under a provider that does not exist, which would fail at the next start instead of now. */
export function checkModelName(spec: string): void {
  const slash = spec.indexOf("/");
  if (slash <= 0 || slash === spec.length - 1) throw new UsageError("Name the model as <provider>/<model>, for example anthropic/claude-haiku-5-5.");
  const known = [...Object.keys(loadProviders()), CLAUDE_CODE];
  const provider = spec.slice(0, slash);
  if (!known.includes(provider)) throw new UsageError(`There is no provider "${provider}". Providers: ${known.join(", ")}. Your own go in providers.json; see docs/guides/providers.md.`);
}

/** Why a provider would not list its models, in words a person can act on. */
export function listFailure(name: string, entry: ProviderEntry, creds: Credentials, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const address = creds.baseUrl ?? entry.baseUrl ?? "";
  if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(address) && /ECONNREFUSED|Unable to connect|ConnectionRefused/i.test(message)) return `Nothing answers at ${address}. Start ${name} on this machine, then try again.`;
  if (/HTTP 40[13] /.test(message)) return `${name} rejected the key (${message.slice(0, 120)}). Save a working one with: keyser login ${name}`;
  if (/timed out|TimeoutError/i.test(message)) return `${name} did not answer in time. Check your network, then try again.`;
  return `${name} did not list its models: ${message}`;
}

/** The effort levels a model accepts, lowest first, and its default. Empty for a model with no such setting or one keyser does not know. */
export function effortsFor(model: string): { levels: string[]; default: string | undefined } {
  if (isClaudeCode(model)) return { levels: CLAUDE_CODE_EFFORTS, default: undefined };
  try {
    const target = resolveModel(model, loadBuiltinProfiles(), loadProviders());
    return effortLevels(target.profile, (target.model.split("/").pop() ?? target.model).split(":")[0] ?? target.model);
  } catch {
    return { levels: [], default: undefined };
  }
}
