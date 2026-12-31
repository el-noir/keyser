// Which of a provider's models to offer first. A long list of names says nothing to someone new, so the ones most
// people want for coding go on top. It only orders what the provider itself listed.

/** For each family of provider, the kinds of model worth offering first, best first. */
const KINDS: [provider: RegExp, kinds: RegExp[]][] = [
  [/^(anthropic|claude)$/, [/sonnet/, /opus/, /haiku/]],
  [/^(openai|chatgpt)$/, [/^gpt-[\d.]+-codex$/, /^gpt-[\d.]+$/, /^gpt-[\d.]+-mini$/]],
  [/^gemini$/, [/^gemini-[\d.]+-pro/, /^gemini-[\d.]+-flash(?!-lite)/]],
  [/^xai$/, [/^grok-[\d.]+$/, /^grok-code/]],
  [/^deepseek$/, [/^deepseek-chat$/, /^deepseek-reasoner$/]],
];

/** The version numbers in a name, without a release date such as 20250929. */
const version = (name: string) => (name.match(/\d+/g) ?? []).filter((n) => n.length < 6).map(Number);

function newer(a: string, b: string): number {
  const [x, y] = [version(a), version(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? -1) !== (y[i] ?? -1)) return (y[i] ?? -1) - (x[i] ?? -1);
  // The same version twice: the plain name is the one that keeps pointing at the current release.
  return a.length - b.length;
}

/** Up to three models to put first: the newest of each kind. Empty for a provider with no known kinds. */
export function suggested(provider: string, models: string[]): string[] {
  const kinds = KINDS.find(([p]) => p.test(provider))?.[1] ?? [];
  const steady = models.filter((m) => !/preview|exp|beta|audio|image|realtime|tts|embedding|search|transcribe/.test(m));
  const picks = kinds.map((kind) => steady.filter((m) => kind.test(m)).sort(newer)[0]).filter((m): m is string => Boolean(m));
  return [...new Set(picks)].slice(0, 3);
}
