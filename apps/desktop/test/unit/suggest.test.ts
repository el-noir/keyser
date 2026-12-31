import { expect, test } from "bun:test";
import { suggested } from "../../src/renderer/features/setup/suggest.ts";

test("the newest of each kind of Claude model comes first, whatever its release date", () => {
  const models = ["claude-3-5-haiku-20241022", "claude-opus-4-1-20250805", "claude-sonnet-4-20250514", "claude-sonnet-4-5-20250929", "claude-3-7-sonnet-20250219", "claude-haiku-4-5-20251001"];
  expect(suggested("anthropic", models)).toEqual(["claude-sonnet-4-5-20250929", "claude-opus-4-1-20250805", "claude-haiku-4-5-20251001"]);
  expect(suggested("claude", models)[0]).toBe("claude-sonnet-4-5-20250929");
});

test("previews and models that are not for chat are passed over", () => {
  expect(suggested("openai", ["gpt-5", "gpt-5.1", "gpt-5.1-mini", "gpt-5.1-codex", "gpt-6-preview", "gpt-4o-audio-preview", "text-embedding-3-large"])).toEqual(["gpt-5.1-codex", "gpt-5.1", "gpt-5.1-mini"]);
  expect(suggested("gemini", ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3-pro-preview"])).toEqual(["gemini-2.5-pro", "gemini-2.5-flash"]);
});

test("a provider Keyser knows nothing about gets no suggestions", () => {
  expect(suggested("lab", ["small", "large"])).toEqual([]);
  expect(suggested("anthropic", [])).toEqual([]);
});
