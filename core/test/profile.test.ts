import { expect, test } from "bun:test";
import { PROVIDERS, resolveModel } from "../src/cli.ts";
import { costOf, loadBuiltinProfiles, parseProfile, resolveProfile } from "../src/profile.ts";
import { buildSystemPrompt } from "../src/prompt.ts";
import { ALL_TOOLS, toolsFor } from "../src/tools/index.ts";

const profiles = loadBuiltinProfiles();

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
  const direct = resolveModel("anthropic/claude-opus-5-6", profiles);
  expect(direct).toMatchObject({ provider: "anthropic", model: "claude-opus-5-6" });
  expect(direct.profile).toMatchObject({ id: "claude-opus", wire: "anthropic" });
  const routed = resolveModel("openrouter/anthropic/claude-opus-5-6", profiles);
  expect(routed.model).toBe("anthropic/claude-opus-5-6");
  expect(routed.profile).toMatchObject({ id: "claude-opus", wire: "openai" });
  expect(routed.entry).toBe(PROVIDERS.openrouter!);
  expect(() => resolveModel("claude-opus-5-6", profiles)).toThrow("<provider>/<model>");
  expect(() => resolveModel("nobody/model", profiles)).toThrow("provider one of");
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
