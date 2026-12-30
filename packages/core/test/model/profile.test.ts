import { expect, test } from "bun:test";
import { loadProviders, loadSavedKeys, resolveCredentials, resolveModel, saveKey } from "../../src/providers/registry.ts";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmp } from "../helpers.ts";
import { costOf, loadBuiltinProfiles, parseProfile, resolveProfile } from "../../src/model/profile.ts";
import { buildSystemPrompt } from "../../src/loop/prompt.ts";
import { ALL_TOOLS, toolsFor } from "../../src/tools/index.ts";

const profiles = loadBuiltinProfiles();
const PROVIDERS = loadProviders({ KEYSER_HOME: "/nonexistent" });

test("the most specific profile wins, and anything unknown falls back to the generic one", () => {
  expect(resolveProfile("claude-opus-5-6", profiles)!.id).toBe("claude-opus");
  expect(resolveProfile("claude-mythos-5-2", profiles)!.id).toBe("claude-fable");
  expect(resolveProfile("claude-haiku-5-5", profiles)!.id).toBe("claude-haiku");
  expect(resolveProfile("claude-next", profiles)!.id).toBe("claude-generic");
  expect(resolveProfile("gemini-3-pro", profiles)!.id).toBe("gemini");
  expect(resolveProfile("deepseek-v4-flash", profiles)!.id).toBe("openai-compatible");
});

test("every built-in profile names real tools", () => {
  for (const p of profiles) expect(toolsFor(p).length).toBeGreaterThan(0);
});

test("--model picks the wire from the provider and the profile from the model family", () => {
  const direct = resolveModel("anthropic/claude-opus-5-6", profiles, PROVIDERS);
  expect(direct).toMatchObject({ provider: "anthropic", model: "claude-opus-5-6" });
  expect(direct.profile).toMatchObject({ id: "claude-opus", wire: "anthropic" });
  const routed = resolveModel("openrouter/anthropic/claude-opus-5-6", profiles, PROVIDERS);
  expect(routed.model).toBe("anthropic/claude-opus-5-6");
  expect(routed.profile).toMatchObject({ id: "claude-opus", wire: "openai" });
  expect(routed.entry).toBe(PROVIDERS.openrouter!);
  expect(() => resolveModel("claude-opus-5-6", profiles, PROVIDERS)).toThrow("<provider>/<model>");
  expect(() => resolveModel("nobody/model", profiles, PROVIDERS)).toThrow("provider one of");
});

test("cost uses the profile's prices and is unknown without them", () => {
  const usage = { input: 1_000_000, output: 100_000, cacheRead: 2_000_000, cacheWrite: 0 };
  expect(costOf(usage, resolveProfile("claude-opus-5-6", profiles)!)).toBeCloseTo(4 + 2 + 0.4, 9);
  expect(costOf(usage, resolveProfile("some-open-model", profiles)!)).toBeUndefined();
});

test("a broken profile is rejected with the missing field named", () => {
  expect(() => parseProfile('{"id":"x","match":["*"],"wire":"openai"}', "x.json")).toThrow('missing "maxOutputTokens"');
  expect(() => parseProfile(JSON.stringify({ ...profiles[0], wire: "smoke" }), "x.json")).toThrow("unknown wire");
});

test("the prefix stays inside its budget", () => {
  // About 4 characters per token: 8,000 characters is the 2,000-token budget for prompt plus tool definitions.
  const prefix = buildSystemPrompt(profiles[0]!, "/work") + JSON.stringify(Object.values(ALL_TOOLS).map((t) => t.spec));
  expect(prefix.length).toBeLessThan(8000);
});

test("users can add providers, and a saved key is used only when the environment has none", () => {
  const home = tmp();
  const env = { KEYSER_HOME: home };
  writeFileSync(join(home, "providers.json"), JSON.stringify({ mylab: { wire: "openai", baseUrl: "http://gpu-box:8000/v1", keyEnv: "MYLAB_KEY" } }));
  const providers = loadProviders(env);
  expect(Object.keys(providers)).toContain("groq");
  const target = resolveModel("mylab/qwen-coder:32b", profiles, providers);
  expect(target).toMatchObject({ provider: "mylab", model: "qwen-coder:32b" });
  expect(target.profile.wire).toBe("openai");

  expect(resolveCredentials("mylab", target.entry, env).source).toBe("missing");
  const path = saveKey("mylab", "saved-key", env);
  if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(resolveCredentials("mylab", target.entry, env)).toEqual({ apiKey: "saved-key", baseUrl: "http://gpu-box:8000/v1", source: "saved" });
  expect(resolveCredentials("mylab", target.entry, { ...env, MYLAB_KEY: "env-key" }).apiKey).toBe("env-key");
  expect(resolveCredentials("ollama", providers.ollama!, env)).toEqual({ baseUrl: "http://localhost:11434/v1", source: "not needed" });
  saveKey("mylab", undefined, env);
  expect(loadSavedKeys(env)).toEqual({});

  mkdirSync(join(home, "bad"));
  writeFileSync(join(home, "bad", "providers.json"), JSON.stringify({ x: { wire: "openai" } }));
  expect(() => loadProviders({ KEYSER_HOME: join(home, "bad") })).toThrow('"x" needs a baseUrl');
});

test("the system prompt carries the day the session started, on the user's own calendar", () => {
  const prompt = buildSystemPrompt(loadBuiltinProfiles()[0]!, "/work", "", new Date(2026, 2, 9, 23, 30));
  expect(prompt).toContain("Today's date: 2026-03-09");
});
