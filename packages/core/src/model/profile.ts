// Model profiles: per-model behaviour as data. Code never checks a model by name; it reads a profile.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { WIRES, type Usage, type Wire } from "../types.ts";
import p0 from "../../../../profiles/models/claude-fable.json" with { type: "json" };
import p1 from "../../../../profiles/models/claude-generic.json" with { type: "json" };
import p2 from "../../../../profiles/models/claude-haiku.json" with { type: "json" };
import p3 from "../../../../profiles/models/claude-opus.json" with { type: "json" };
import p4 from "../../../../profiles/models/claude-sonnet.json" with { type: "json" };
import p5 from "../../../../profiles/models/gemini.json" with { type: "json" };
import p6 from "../../../../profiles/models/gpt.json" with { type: "json" };
import p7 from "../../../../profiles/models/openai-compatible.json" with { type: "json" };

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
  /**
   * Which effort levels each model in the family accepts, lowest first. The entry whose pattern has the most literal
   * characters wins, as with `match`. A model no entry matches, or one with an empty list, takes no effort setting.
   * `default` is what the provider uses when none is sent, shown to the user where the profile sets no `effort` of its own.
   */
  effortLevels?: { match: string[]; levels: string[]; default?: string }[];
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
    /** Models, as in `match`, that note between their steps what they found and do next, and send it only when asked to. */
    notes?: string[];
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

// The built-in profiles are imported, not read from disk, so they travel inside a compiled one-file program.
const BUILTIN: [string, unknown][] = [["claude-fable.json", p0], ["claude-generic.json", p1], ["claude-haiku.json", p2], ["claude-opus.json", p3], ["claude-sonnet.json", p4], ["gemini.json", p5], ["gpt.json", p6], ["openai-compatible.json", p7]];

/** The built-in profiles in file-name order. Give a folder to read profiles from there instead. */
export function loadBuiltinProfiles(dir?: string): Profile[] {
  if (!dir) return BUILTIN.map(([name, data]) => parseProfile(JSON.stringify(data), name));
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => parseProfile(readFileSync(join(dir, f), "utf8"), f));
}

export function globMatch(pattern: string, value: string): boolean {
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

/** The effort levels `model` accepts under this profile, lowest first, and the level in force when none is chosen. */
export function effortLevels(profile: Profile, model: string): { levels: string[]; default: string | undefined } {
  let best: { levels: string[]; default?: string; score: number } | undefined;
  for (const entry of profile.effortLevels ?? []) {
    for (const pattern of entry.match) {
      if (!globMatch(pattern, model)) continue;
      const score = pattern.replaceAll("*", "").length;
      if (!best || score > best.score) best = { ...entry, score };
    }
  }
  const levels = best?.levels ?? [];
  const preset = profile.effort && levels.includes(profile.effort) ? profile.effort : undefined;
  return { levels, default: preset ?? best?.default };
}
