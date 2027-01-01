// Small pieces of an answer that every wire reads the same way.

/** Arguments that cannot be read become a marker, which the tool layer turns into an error result for the model. */
export function parseArgs(args: string): Record<string, unknown> {
  if (!args.trim()) return {};
  try {
    const v = JSON.parse(args) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { __invalid_json: args };
  } catch {
    return { __invalid_json: args };
  }
}

/** A token count as a number. One that is missing or nonsense counts as none: it must not spoil the sum a budget is held to. */
export const tokens = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);
