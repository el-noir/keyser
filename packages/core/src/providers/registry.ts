// Which providers exist, and where each one's key comes from. Providers are data: the built-in list in providers.json,
// plus the user's own in ~/.keyser/providers.json. Saved keys live in ~/.keyser/auth.json.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { resolveProfile, type Profile } from "../model/profile.ts";
import { WIRES, type Wire } from "../types.ts";
// Imported, not read from disk, so the list travels inside a compiled one-file program.
import builtin from "../../../../profiles/providers.json" with { type: "json" };

export interface ProviderEntry {
  wire: Wire;
  baseUrl?: string;
  /** Environment variable holding the key. A provider without one needs no key, such as a local server. */
  keyEnv?: string;
  baseUrlEnv?: string;
  /** "chatgpt" or "claude": the user signs in and calls are paid from their plan. */
  auth?: "chatgpt" | "claude";
}

type Env = Record<string, string | undefined>;

export const homeDir = (env: Env = process.env) => env.KEYSER_HOME ?? join(homedir(), ".keyser");


function readJson<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (err) {
    throw new Error(`${path} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function loadProviders(env: Env = process.env): Record<string, ProviderEntry> {
  const userFile = join(homeDir(env), "providers.json");
  const all = { ...(structuredClone(builtin) as Record<string, ProviderEntry>), ...readJson<Record<string, ProviderEntry>>(userFile) };
  // "$schema" is for the user's editor, not a provider.
  delete (all as Record<string, unknown>).$schema;
  for (const [name, entry] of Object.entries(all)) {
    if (!WIRES.includes(entry.wire)) throw new Error(`Provider "${name}" has unknown wire "${entry.wire}". Use one of: ${WIRES.join(", ")}.`);
    if (entry.wire !== "anthropic" && !entry.baseUrl && !entry.baseUrlEnv) throw new Error(`Provider "${name}" needs a baseUrl.`);
  }
  return all;
}

const authFile = (env: Env) => join(homeDir(env), "auth.json");

export function loadSavedKeys(env: Env = process.env): Record<string, string> {
  return readJson<Record<string, string>>(authFile(env)) ?? {};
}

/** Saves or removes a provider's key. The file is readable only by its owner. */
export function saveKey(provider: string, key: string | undefined, env: Env = process.env): string {
  const keys = loadSavedKeys(env);
  if (key === undefined) delete keys[provider];
  else keys[provider] = key;
  const path = authFile(env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(keys, null, 2) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

export interface ModelTarget {
  provider: string;
  entry: ProviderEntry;
  /** The model id sent to the provider. */
  model: string;
  profile: Profile;
}

export function resolveModel(spec: string, profiles: Profile[], providers: Record<string, ProviderEntry>, override?: Profile): ModelTarget {
  const slash = spec.indexOf("/");
  const provider = slash > 0 ? spec.slice(0, slash) : "";
  const entry = providers[provider];
  if (!entry) throw new Error(`--model must be <provider>/<model>, with provider one of: ${Object.keys(providers).join(", ")}. Got "${spec}".`);
  const model = spec.slice(slash + 1);
  if (!model) throw new Error(`--model "${spec}" names no model.`);
  // Profiles describe the model family, whichever provider serves it, so match on the last path segment.
  const family = (model.split("/").pop() ?? model).split(":")[0] ?? model;
  const found = override ?? resolveProfile(family, profiles);
  if (!found) throw new Error(`No profile matches model "${model}".`);
  return { provider, entry, model, profile: { ...found, wire: entry.wire } };
}

export interface Credentials {
  apiKey?: string;
  baseUrl?: string;
  /** Where the key was found, for `keyser providers`. */
  source: "environment" | "saved" | "not needed" | "missing" | "sign-in";
  /** Which sign-in flow this credential uses, when source is "sign-in". */
  auth?: "chatgpt" | "claude";
}

/** The environment wins over a saved key, so a CI or rig run is never surprised by a developer's login. */
export function resolveCredentials(provider: string, entry: ProviderEntry, env: Env = process.env, baseUrlFlag?: string): Credentials {
  const baseUrl = baseUrlFlag ?? (entry.baseUrlEnv ? env[entry.baseUrlEnv] : undefined) ?? entry.baseUrl;
  if (entry.auth) return { baseUrl, source: "sign-in", auth: entry.auth };
  const fromEnv = entry.keyEnv ? env[entry.keyEnv] : undefined;
  if (fromEnv) return { apiKey: fromEnv, baseUrl, source: "environment" };
  const saved = loadSavedKeys(env)[provider];
  if (saved) return { apiKey: saved, baseUrl, source: "saved" };
  return { baseUrl, source: entry.keyEnv ? "missing" : "not needed" };
}
