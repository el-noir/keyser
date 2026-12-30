// Streaming HTTP for the fetch-based wires: retries with backoff, and a stall timeout so a hung stream cannot hang a run.
import { ProviderError } from "../types.ts";

export interface StreamOptions {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  signal?: AbortSignal;
  /** Abort when no bytes arrive for this long. */
  idleMs?: number;
  maxRetries?: number;
  /** HTTP statuses that must not be retried even though they usually are, such as a plan's usage limit. */
  noRetry?: number[];
  /** Base backoff delay. Tests lower it. */
  backoffMs?: number;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason ?? new Error("aborted")); }, { once: true });
  });

/**
 * POSTs a JSON body and calls `onData` with each parsed SSE `data:` payload.
 * A failure before any event was delivered is retried; after that the error surfaces, because the caller holds partial state.
 */
export async function streamSse(opts: StreamOptions, onData: (data: unknown) => void): Promise<void> {
  const maxRetries = opts.maxRetries ?? 4;
  const backoff = opts.backoffMs ?? (Number(process.env.KEYSER_BACKOFF_MS) || 1000);
  for (let attempt = 0; ; attempt++) {
    let delivered = false;
    try {
      await once(opts, (d) => { delivered = true; onData(d); });
      return;
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      const retryable = err instanceof ProviderError ? err.retryable : true;
      if (!retryable || delivered || attempt >= maxRetries) throw err;
      const after = err instanceof RetryAfter ? err.ms : 0;
      await sleep(Math.max(after, backoff * 2 ** attempt), opts.signal);
    }
  }
}

class RetryAfter extends ProviderError {
  constructor(message: string, status: number, readonly ms: number) {
    super(message, status, true);
  }
}

async function once(opts: StreamOptions, onData: (data: unknown) => void): Promise<void> {
  const idleMs = opts.idleMs ?? 120_000;
  const ctl = new AbortController();
  const onAbort = () => ctl.abort(opts.signal?.reason);
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctl.abort(new ProviderError(`No data from the model for ${idleMs / 1000}s`, undefined, true)), idleMs);
  };
  try {
    arm();
    const res = await fetch(opts.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", ...opts.headers },
      body: JSON.stringify(opts.body),
      signal: ctl.signal,
    });
    if (!res.ok || !res.body) {
      const text = (await res.text().catch(() => "")).slice(0, 2000);
      const message = `HTTP ${res.status} from ${new URL(opts.url).host}: ${text}`;
      if ((res.status === 429 || res.status >= 500 || res.status === 408) && !opts.noRetry?.includes(res.status)) {
        const seconds = Number(res.headers.get("retry-after"));
        throw new RetryAfter(message, res.status, Number.isFinite(seconds) ? seconds * 1000 : 0);
      }
      throw new ProviderError(message, res.status, false);
    }
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      arm();
      buffer += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        onData(JSON.parse(payload));
      }
    }
  } catch (err) {
    if (ctl.signal.aborted && ctl.signal.reason instanceof ProviderError) throw ctl.signal.reason;
    throw err;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}
