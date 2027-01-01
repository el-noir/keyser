// Small pieces of an answer that every wire reads the same way.

const object = (args: string): Record<string, unknown> | undefined => {
  try {
    const v = JSON.parse(args) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Mends what smaller models get wrong inside a quoted text: a line break or a tab written as it is, and a backslash
 * before a letter that JSON gives no meaning to, as in `\d` or `\$`. What is missing altogether is never made up.
 */
const mend = (args: string): string =>
  args.replace(/"(?:[^"\\]|\\[\s\S])*"/g, (text) =>
    text
      .replace(/\\([\s\S])/g, (pair: string, c: string) => (c === "'" ? "'" : /["\\/bfnrtu]/.test(c) ? pair : `\\\\${c}`))
      .replace(/[\u0000-\u001f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`),
  );

/** Arguments that cannot be read become a marker, which the tool layer turns into an error result for the model. */
export function parseArgs(args: string): Record<string, unknown> {
  if (!args.trim()) return {};
  return object(args) ?? object(mend(args)) ?? { __invalid_json: args };
}

/** The arguments as they go back to the provider. Strict servers refuse the whole conversation over one that is not JSON, so what cannot be read stays out. */
export const argsToSend = (args: string): string => {
  if (object(args)) return args;
  const input = parseArgs(args);
  return JSON.stringify("__invalid_json" in input ? {} : input);
};

/** A token count as a number. One that is missing or nonsense counts as none: it must not spoil the sum a budget is held to. */
export const tokens = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);
