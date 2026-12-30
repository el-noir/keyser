// web_search: one query, a short list of results. Where the results come from is a chain: a search service the user
// has a key for, then the model provider's own search, then a keyless public search page.
import Anthropic from "@anthropic-ai/sdk";
import { ToolError, type Tool } from "@agent-harness/core/tools/types.ts";
import { decodeEntities } from "./html.ts";
import { WEB_NOTICE } from "./fetch.ts";

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchAnswer {
  results: SearchResult[];
  /** Prose written by a provider that answers in words, such as a model's own search. */
  summary?: string;
}

export interface SearchSource {
  /** The name shown to the user and the model. */
  name: string;
  search(query: string, limit: number, signal?: AbortSignal): Promise<SearchAnswer>;
}

type Fetch = typeof fetch;
const TIMEOUT_MS = 20_000;

async function getJson(doFetch: Fetch, name: string, url: string, init: RequestInit, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const res = await doFetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok) {
    const body = (await res.text().catch(() => "")).slice(0, 200);
    const why = res.status === 401 || res.status === 403 ? "it rejected the key. Save a new one with: keyser login search" : res.status === 429 ? "its usage limit is reached" : `it answered ${res.status} ${body}`.trim();
    throw new Error(`${name}: ${why}`);
  }
  return (await res.json()) as Record<string, unknown>;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const rows = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);

/** A search service that takes a key. `key` names the environment variable that can hold it. */
export interface KeyedService {
  label: string;
  keyEnv: string;
  /** Where a user gets a key. */
  signup: string;
  source(key: string, doFetch?: Fetch): SearchSource;
}

export const SEARCH_SERVICES: Record<string, KeyedService> = {
  brave: {
    label: "Brave Search",
    keyEnv: "BRAVE_API_KEY",
    signup: "https://brave.com/search/api/",
    source: (key, doFetch = fetch) => ({
      name: "Brave Search",
      async search(query, limit, signal) {
        const data = await getJson(doFetch, "Brave Search", `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`, { headers: { "x-subscription-token": key, accept: "application/json" } }, signal);
        const web = (data.web ?? {}) as Record<string, unknown>;
        return { results: rows(web.results).map((r) => ({ title: str(r.title), url: str(r.url), snippet: str(r.description) })) };
      },
    }),
  },
  tavily: {
    label: "Tavily",
    keyEnv: "TAVILY_API_KEY",
    signup: "https://tavily.com/",
    source: (key, doFetch = fetch) => ({
      name: "Tavily",
      async search(query, limit, signal) {
        const data = await getJson(doFetch, "Tavily", "https://api.tavily.com/search", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ query, max_results: limit }) }, signal);
        return { results: rows(data.results).map((r) => ({ title: str(r.title), url: str(r.url), snippet: str(r.content) })) };
      },
    }),
  },
  exa: {
    label: "Exa",
    keyEnv: "EXA_API_KEY",
    signup: "https://exa.ai/",
    source: (key, doFetch = fetch) => ({
      name: "Exa",
      async search(query, limit, signal) {
        const data = await getJson(doFetch, "Exa", "https://api.exa.ai/search", { method: "POST", headers: { "x-api-key": key, "content-type": "application/json" }, body: JSON.stringify({ query, numResults: limit, contents: { text: { maxCharacters: 400 } } }) }, signal);
        return { results: rows(data.results).map((r) => ({ title: str(r.title), url: str(r.url), snippet: str(r.text) || str(r.summary) })) };
      },
    }),
  },
  firecrawl: {
    label: "Firecrawl",
    keyEnv: "FIRECRAWL_API_KEY",
    signup: "https://www.firecrawl.dev/",
    source: (key, doFetch = fetch) => ({
      name: "Firecrawl",
      async search(query, limit, signal) {
        const data = await getJson(doFetch, "Firecrawl", "https://api.firecrawl.dev/v2/search", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ query, limit }) }, signal);
        // The list sits under data.web in the current API and directly under data in the one before it.
        const list = Array.isArray(data.data) ? data.data : ((data.data ?? {}) as Record<string, unknown>).web;
        return { results: rows(list).map((r) => ({ title: str(r.title), url: str(r.url), snippet: str(r.description) || str(r.snippet) })) };
      },
    }),
  },
};

const tagless = (html: string) => decodeEntities(html.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

/** Results out of DuckDuckGo's plain HTML page. Its links pass through a redirect that carries the real address. */
export function parseDuckDuckGo(html: string): SearchResult[] {
  const out: SearchResult[] = [];
  const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1);
  for (const block of blocks) {
    const link = /<a[^>]+class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block) ?? /<a[^>]+href="([^"]+)"[^>]+class="[^"]*\bresult__a\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!link) continue;
    let url = decodeEntities(link[1]!);
    const through = /[?&]uddg=([^&]+)/.exec(url);
    if (through) url = decodeURIComponent(through[1]!);
    else if (url.startsWith("//")) url = `https:${url}`;
    // Paid placements go through an ad redirect instead of naming a page.
    if (!/^https?:\/\//i.test(url) || /duckduckgo\.com\/y\.js/.test(url)) continue;
    const snippet = /class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i.exec(block)?.[1] ?? "";
    out.push({ title: tagless(link[2]!), url, snippet: tagless(snippet) });
  }
  return out;
}

/** Needs no key. It reads a public page that was not made for programs, so it can stop working without notice. */
export const duckDuckGo = (doFetch: Fetch = fetch): SearchSource => ({
  name: "DuckDuckGo (no key)",
  async search(query, limit, signal) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const res = await doFetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36", accept: "text/html", "accept-language": "en-US,en;q=0.9" },
    });
    if (!res.ok) throw new Error(`DuckDuckGo answered ${res.status}`);
    const html = await res.text();
    const results = parseDuckDuckGo(html).slice(0, limit);
    if (!results.length && /anomaly|captcha|challenge/i.test(html)) throw new Error("DuckDuckGo asked for a human check, which happens after many searches from one address");
    return { results };
  },
});

/**
 * Claude's own web search, run by Anthropic as part of a model call. It costs a model call plus Anthropic's fee per
 * search, and answers in words with its sources. The basic tool version is used because every Claude model and
 * platform that has web search accepts it.
 */
export function claudeSearch(opts: { model: string; apiKey?: string; baseUrl?: string; client?: Pick<Anthropic, "messages"> }): SearchSource {
  const client = opts.client ?? new Anthropic({ ...(opts.apiKey ? { apiKey: opts.apiKey } : {}), ...(opts.baseUrl ? { baseURL: opts.baseUrl } : {}), maxRetries: 2 });
  return {
    name: "Claude web search",
    async search(query, limit, signal) {
      let message: Anthropic.Message;
      try {
        message = await client.messages.create(
          {
            model: opts.model,
            max_tokens: 2000,
            tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 2 }],
            messages: [{ role: "user", content: `Search the web for: ${query}\n\nReply with the most useful findings as short bullet points, each with the address of its source. No introduction and no closing remarks.` }],
          },
          { signal },
        );
      } catch (err) {
        if (err instanceof Anthropic.AuthenticationError) throw new Error("Claude web search: Anthropic rejected the key");
        if (err instanceof Anthropic.RateLimitError) throw new Error("Claude web search: rate limited");
        if (err instanceof Anthropic.APIError) throw new Error(`Claude web search: ${err.status ?? ""} ${err.message}`.trim());
        throw err;
      }
      const results: SearchResult[] = [];
      let summary = "";
      for (const block of message.content) {
        if (block.type === "text") summary += block.text;
        // A failed search arrives as one error object where the list would be.
        else if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
          for (const r of block.content) if (r.type === "web_search_result") results.push({ title: r.title, url: r.url, snippet: r.page_age ? `(${r.page_age})` : "" });
        }
      }
      if (message.stop_reason === "refusal") throw new Error("Claude web search: the model declined this search");
      return { results: results.slice(0, limit), summary: summary.trim() };
    },
  };
}

export function formatResults(query: string, source: string, answer: SearchAnswer): string {
  if (!answer.results.length && !answer.summary) return `No results for "${query}" from ${source}. Try other words.`;
  const list = answer.results.map((r, i) => `${i + 1}. ${r.title || r.url}\n   ${r.url}${r.snippet ? `\n   ${r.snippet.replace(/\s+/g, " ").slice(0, 400)}` : ""}`).join("\n");
  const parts = [`${WEB_NOTICE}\nResults for "${query}" from ${source}:`];
  if (answer.summary) parts.push(answer.summary);
  if (list) parts.push(answer.summary ? `Sources:\n${list}` : list);
  parts.push("Read a result in full with web_fetch.");
  return parts.join("\n\n");
}

const MAX_RESULTS = 8;

/** `sources` are tried in order; the first that answers wins, and a failure moves on to the next. */
export function webSearchTool(sources: SearchSource[], onSearched?: () => void): Tool {
  return {
    readOnly: true,
    spec: {
      name: "web_search",
      description: `Search the web. Returns up to ${MAX_RESULTS} results as title, address and a short extract. Use it for anything that may have changed since you were trained: current library versions, API documentation, an error message. Then read the best result with web_fetch.`,
      schema: {
        type: "object",
        properties: {
          query: { type: "string", description: "What to search for, in a few words" },
          limit: { type: "integer", description: `How many results, 1 to ${MAX_RESULTS}. Default 5` },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
    async run(input, ctx) {
      const query = String(input.query).trim();
      if (!query) throw new ToolError("The query is empty.");
      const limit = Math.min(MAX_RESULTS, Math.max(1, Number(input.limit ?? 5)));
      if (!sources.length) throw new ToolError("Web search is not set up. The user can add a search key with: keyser login search");
      const failures: string[] = [];
      for (const source of sources) {
        try {
          const answer = await source.search(query, limit, ctx.signal);
          onSearched?.();
          const note = failures.length ? `\n\n[${failures.join("; ")}, so this came from ${source.name}.]` : "";
          return formatResults(query, source.name, answer) + note;
        } catch (err) {
          if (ctx.signal?.aborted) throw err;
          failures.push(err instanceof Error ? err.message : String(err));
        }
      }
      throw new ToolError(`Web search failed. ${failures.join("; ")}. The user can add a search key with: keyser login search`);
    },
  };
}
