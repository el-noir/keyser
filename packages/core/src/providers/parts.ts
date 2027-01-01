// Small pieces of an answer that every wire reads the same way.

const object = (args: string): Record<string, unknown> | undefined => {
  try {
    const v = JSON.parse(args) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

/** Backslashes before these stand for a letter in JSON, and before these in a command they only quote it. */
const KNOWN = /^\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})$/;
const QUOTED = /^\\[$'`!]$/;

/**
 * Mends what smaller models get wrong inside a quoted text: a line break or a tab written as it is, and a backslash
 * that JSON gives no meaning to, as in `\d` or `\$`. Such a model forgot to write its backslashes twice, so the `\b`
 * beside it is no backspace either. Undefined where a `\n` could be a line break or the start of a folder's name:
 * a wrong guess would run another command than the one that was meant. What is missing is never made up.
 */
function mend(args: string): string | undefined {
  let key = "";
  let unclear = false;
  const mended = args.replace(/"((?:[^"\\]|\\[\s\S])*)"(\s*:)?/g, (whole, text: string, colon?: string) => {
    if (colon) {
      key = text;
      return whole;
    }
    const pairs = text.match(/\\(?:u[0-9a-fA-F]{4}|[\s\S])/g) ?? [];
    const strays = pairs.filter((pair) => !KNOWN.test(pair));
    // In a path and in a pattern every backslash is meant as one.
    const plain = key === "path" || key === "pattern";
    if (strays.length && !plain && pairs.some((pair) => /^\\[nrt]$/.test(pair)) && (/\b[A-Za-z]:\\/.test(text) || (key === "command" && strays.some((pair) => !QUOTED.test(pair))))) unclear = true;
    const fixed = text.replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (pair: string, c: string) =>
      pair === "\\'" ? "'"
      : !KNOWN.test(pair) || (strays.length && (plain ? /[a-z]/ : /[bf]/).test(c)) ? `\\${pair}`
      : pair);
    return `"${fixed.replace(/[\u0000-\u001f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;
  });
  return unclear ? undefined : mended;
}

/** Arguments that cannot be read become a marker, which the tool layer turns into an error result for the model. */
export function parseArgs(args: string): Record<string, unknown> {
  if (!args.trim()) return {};
  return object(args) ?? object(mend(args) ?? "") ?? { __invalid_json: args };
}

/** The arguments as they go back to the provider. Strict servers refuse the whole conversation over one that is not JSON, so what cannot be read stays out. */
export const argsToSend = (args: string): string => {
  if (object(args)) return args;
  const input = parseArgs(args);
  return JSON.stringify("__invalid_json" in input ? {} : input);
};

/** A token count as a number. One that is missing or nonsense counts as none: it must not spoil the sum a budget is held to. */
export const tokens = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);
