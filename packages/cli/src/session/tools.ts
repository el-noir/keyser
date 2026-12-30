// The tools a session offers beyond the engine's own five, and where web search gets its results.
import type { ModelTarget, Credentials } from "@agent-harness/core/providers/registry.ts";
import { loadSavedKeys } from "@agent-harness/core/providers/registry.ts";
import { ALL_TOOLS, type Tool } from "@agent-harness/core/tools/index.ts";
import { webFetchTool } from "@agent-harness/tools/web/fetch.ts";
import { SEARCH_SERVICES, claudeSearch, duckDuckGo, webSearchTool, type SearchSource } from "@agent-harness/tools/web/search.ts";

type Env = Record<string, string | undefined>;

/** The name a search service's key is saved under, beside the model providers' keys. */
export const searchKeyName = (service: string) => `search:${service}`;

/** The search services the user has a key for, the environment first. */
export interface SearchKey {
  service: string;
  key: string;
  from: "environment" | "saved";
}

export function keyedSearch(env: Env = process.env): SearchKey[] {
  const saved = loadSavedKeys(env);
  const found: SearchKey[] = [];
  for (const [service, def] of Object.entries(SEARCH_SERVICES)) {
    const fromEnv = env[def.keyEnv];
    const key = fromEnv || saved[searchKeyName(service)];
    if (key) found.push({ service, key, from: fromEnv ? "environment" : "saved" });
  }
  return found;
}

/**
 * Where web search looks, in order: a service the user gave a key for, then Claude's own search when the session's
 * model is Claude with an API key, then the keyless page. A source that fails hands over to the next.
 */
export function searchSources(target?: Pick<ModelTarget, "entry" | "model">, creds?: Credentials, env: Env = process.env): SearchSource[] {
  const sources = keyedSearch(env).map(({ service, key }) => SEARCH_SERVICES[service]!.source(key));
  // Only with a key of the user's own: a plan sign-in is for the model, and search there is billed differently.
  if (target?.entry.wire === "anthropic" && !target.entry.auth && creds?.apiKey) sources.push(claudeSearch({ model: target.model, apiKey: creds.apiKey, ...(creds.baseUrl ? { baseUrl: creds.baseUrl } : {}) }));
  sources.push(duckDuckGo());
  return sources;
}

/** Every tool this session can offer, by name. The model's profile picks which of them are sent. */
export function sessionTools(opts: { web: boolean; target: Pick<ModelTarget, "entry" | "model">; creds: Credentials; onWeb: () => void }): Record<string, Tool | undefined> {
  const registry: Record<string, Tool | undefined> = { ...ALL_TOOLS };
  if (opts.web) {
    registry.web_search = webSearchTool(searchSources(opts.target, opts.creds), opts.onWeb);
    registry.web_fetch = webFetchTool({ onFetched: opts.onWeb });
  }
  return registry;
}
