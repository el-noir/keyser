// Private mode: for code that must not leave this machine. The model has to run here, the web and outside tools are
// off, commands are kept off the network, and every request keyser itself makes is checked and counted, so the
// session can say at the end where things went and that nothing went anywhere else.

/** True for this machine's own addresses. A name that merely resolves to one is not taken on trust. */
export function isThisMachine(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/** The host and port a request is for, or undefined when the address cannot be read. */
export function hostOf(url: string | undefined): string | undefined {
  try {
    return url ? new URL(url).host || undefined : undefined;
  } catch {
    return undefined;
  }
}

export const isLocalUrl = (url: string | undefined) => {
  const host = hostOf(url);
  return host !== undefined && isThisMachine(new URL(url!).hostname);
};

export class PrivateError extends Error {}

export interface Egress {
  /** Requests let through, by where they went. */
  sent: Map<string, number>;
  /** Requests stopped before they left, by where they were for. */
  refused: Map<string, number>;
  /** One sentence for the end of a run. */
  summary: () => string;
  /** Rows for /private and /status. */
  lines: () => string[];
  /** Puts the original `fetch` back. For tests. */
  restore: () => void;
}

const total = (counts: Map<string, number>) => [...counts.values()].reduce((a, b) => a + b, 0);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const places = (counts: Map<string, number>) => [...counts].map(([host, n]) => `${host} (${n})`).join(", ");

/**
 * Wraps `fetch` so that a request for anywhere but this machine is refused before it leaves, and every request is
 * counted. Everything keyser itself sends goes through `fetch`: the model, sign-in, model lists, web tools.
 */
export function guardEgress(scope: { fetch: typeof fetch } = globalThis): Egress {
  const original = scope.fetch;
  const sent = new Map<string, number>();
  const refused = new Map<string, number>();
  const guarded = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const host = hostOf(url) ?? "an address that could not be read";
    if (!isLocalUrl(url)) {
      refused.set(host, (refused.get(host) ?? 0) + 1);
      throw new PrivateError(`Private mode: nothing may leave this machine, and this request was for ${host}. It was not sent.`);
    }
    sent.set(host, (sent.get(host) ?? 0) + 1);
    return original(input, init);
  }) as typeof fetch;
  Object.assign(guarded, original);
  scope.fetch = guarded;
  return {
    sent,
    refused,
    summary: () => `Private: ${plural(total(sent), "request")} made, all to this machine${sent.size ? ` (${places(sent)})` : ""}. ${total(refused) ? `${plural(total(refused), "request")} for somewhere else ${total(refused) === 1 ? "was" : "were"} refused and not sent: ${places(refused)}.` : "Nothing was sent anywhere else."}`,
    lines: () => [
      `sent      ${total(sent) ? places(sent) : "nothing yet"}`,
      `refused   ${total(refused) ? `${places(refused)}; not sent` : "nothing"}`,
    ],
    restore: () => {
      scope.fetch = original;
    },
  };
}

/** What private mode switches off, for the status screen and the guide. */
export const PRIVATE_OFF = "web search and page reading, the browser, MCP servers";
