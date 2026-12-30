// Model profiles: per-model behaviour as data. Code never checks a model by name; it reads a profile.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WIRES, type Usage, type Wire } from "./types.ts";

export interface Profile {
  id: string;
  /** Glob patterns (only `*`) matched against the model id. */
  match: string[];
  wire: Wire;
  maxOutputTokens: number;
  /** Tool names, in the fixed order they are sent. */
  tools: string[];
  /**
   * How many tokens the model can read at once. When a conversation nears it, the earlier part is summarised. Unset
   * means the size is not known: the conversation is then summarised only once the provider refuses it as too long.
   */
  contextWindow?: number;
  /** Largest tool result, in characters, that enters the conversation. The rest spills to a file. */
  toolOutputCap: number;
  bashTimeoutSec: number;
  bashMaxTimeoutSec: number;
  /** True when the model can be sent pictures. Tools that return one say so in words otherwise. */
  vision?: boolean;
  /** Reasoning effort, passed in the form the wire understands. Omitted when unset. */
  effort?: string;
  /** Extra text appended to the system prompt for this model family. */
  promptAddendum?: string;
  /** US dollars per million tokens. Cost is reported as unknown when unset. */
  price?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  anthropic?: {
    /** Send `thinking: {type: "adaptive"}`. Leave false for models that reject or do not need it. */
    adaptiveThinking?: boolean;
    /** Server-side refusal fallback: "default", a list of model ids, or false to turn it off. */
    fallbacks?: "default" | string[] | false;
    /** Stream tool inputs as they are generated. Turn off behind proxies that reject the field. */
    eagerToolStreaming?: boolean;
  };
  openai?: {
    /** Name of the output-limit field: `max_tokens` or `max_completion_tokens`. */
    maxTokensParam?: string;
    /** Extra fields merged into every request body. */
    extraBody?: Record<string, unknown>;
  };
  google?: { extraGenerationConfig?: Record<string, unknown> };
}

const REQUIRED: (keyof Profile)[] = ["id", "match", "wire", "maxOutputTokens", "tools", "toolOutputCap", "bashTimeoutSec", "bashMaxTimeoutSec"];

export function parseProfile(text: string, source: string): Profile {
  const p = JSON.parse(text) as Profile;
  for (const key of REQUIRED) {
    if (p[key] === undefined) throw new Error(`Profile ${source} is missing "${key}"`);
  }
  if (!WIRES.includes(p.wire)) throw new Error(`Profile ${source} has unknown wire "${p.wire}"`);
  return p;
}

const builtinDir = join(dirname(fileURLToPath(import.meta.url)), "..", "profiles");

export function loadBuiltinProfiles(dir = builtinDir): Profile[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => parseProfile(readFileSync(join(dir, f), "utf8"), f));
}

function globMatch(pattern: string, value: string): boolean {
  const re = new RegExp("^" + pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
  return re.test(value);
}

/** The most specific matching profile wins: the one whose pattern has the most literal characters. */
export function resolveProfile(model: string, profiles: Profile[]): Profile | undefined {
  let best: { profile: Profile; score: number } | undefined;
  for (const profile of profiles) {
    for (const pattern of profile.match) {
      if (!globMatch(pattern, model)) continue;
      const score = pattern.replaceAll("*", "").length;
      if (!best || score > best.score) best = { profile, score };
    }
  }
  return best?.profile;
}

/** Cost in US dollars, or undefined when the profile has no price. */
export function costOf(usage: Usage, profile: Profile): number | undefined {
  const price = profile.price;
  if (!price) return undefined;
  const cacheRead = price.cacheRead ?? price.input * 0.1;
  const cacheWrite = price.cacheWrite ?? price.input * 1.25;
  return (usage.input * price.input + usage.output * price.output + usage.cacheRead * cacheRead + usage.cacheWrite * cacheWrite) / 1e6;
}
