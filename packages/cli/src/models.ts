import { effortLevels, loadBuiltinProfiles } from "@agent-harness/core/profile.ts";
import { loadProviders, resolveModel } from "@agent-harness/core/providers/registry.ts";
import { CLAUDE_CODE_EFFORTS, isClaudeCode } from "./claudecode.ts";
// Asks a provider which models it serves. Used by `ah models`, `ah setup` and `ah doctor`.
import { tokenFor } from "./auth.ts";
import type { Credentials, ProviderEntry } from "@agent-harness/core/providers/registry.ts";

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

/** The effort levels a model accepts, lowest first, and its default. Empty for a model with no such setting or one ah does not know. */
export function effortsFor(model: string): { levels: string[]; default: string | undefined } {
  if (isClaudeCode(model)) return { levels: CLAUDE_CODE_EFFORTS, default: undefined };
  try {
    const target = resolveModel(model, loadBuiltinProfiles(), loadProviders());
    return effortLevels(target.profile, (target.model.split("/").pop() ?? target.model).split(":")[0] ?? target.model);
  } catch {
    return { levels: [], default: undefined };
  }
}
