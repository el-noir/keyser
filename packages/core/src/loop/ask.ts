// Asks the model, and asks again when the answer was lost on the way. An unfinished answer is thrown away whole: the
// conversation is as it was before, so the same request can simply be sent again.
import { secondMs, everySecond } from "../providers/http.ts";
import { ProviderError, type CompleteOptions, type ModelRequest, type ModelResponse, type Provider, type Trouble, type Usage } from "../types.ts";
import { isOverflow } from "./compact.ts";

/** What a screen needs to show that an answer was lost and is being asked for again. */
export interface Retry {
  /** What happened and what comes next, in plain words: "The connection dropped. Trying again in 4 seconds." */
  line: string;
  /** What happened, without the rest. */
  why: string;
  /** Which try has just failed, counted from 1. */
  attempt: number;
  waitMs: number;
  /** How many characters of the answer were shown and no longer count. They are sent again from the start. */
  takeBack: number;
}

export interface Patience {
  /** Seconds to keep trying, counted while the computer is awake. */
  seconds?: number;
  /** False while nothing has ever come from this model. A wrong address is then likelier than a lost network. */
  worked?: boolean;
  onRetry?: (retry: Retry, trouble: Trouble, error: string) => void;
  /** Told what a lost answer cost, where that is known. */
  onLost?: (usage: Usage) => void;
}

/** Seconds before each new try. The last one repeats. */
const WAITS = [1, 2, 4, 8, 15, 30, 60];
/** Seconds to keep trying to reach a model that has never answered. */
const NEVER_WORKED = 60;
/** Most tries where the request itself may be at fault, and where each lost answer has to be paid for. */
const MOST: Partial<Record<Trouble, number>> = { server: 12, damaged: 6 };
const MOST_PAID = 8;

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
/** A time as people say it. */
export function span(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 120) return count(seconds, "second");
  return seconds < 7200 ? count(Math.round(seconds / 60), "minute") : count(Math.round(seconds / 3600), "hour");
}

/** Ends the wait for something the moment the person presses stop, whether or not that something listens. */
export function untilStopped<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** Waits by the clock on the wall, in short steps, so a computer that slept through the wait carries straight on. */
async function rest(ms: number, signal?: AbortSignal): Promise<void> {
  for (let left = ms; left > 0; ) {
    const step = Math.min(left, 1000);
    const began = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await untilStopped(new Promise<void>((done) => (timer = setTimeout(done, step))), signal).finally(() => clearTimeout(timer));
    left -= Math.max(step, Date.now() - began);
  }
  signal?.throwIfAborted();
}

/** The error that ends the run: what went wrong, and what was tried or can be done about it. */
const final = (err: ProviderError, more: string) => new ProviderError(`${err.message.replace(/\.?\s*$/, ".")} ${more}`.trim(), { status: err.status, why: err.why });

export async function askModel(provider: Provider, request: ModelRequest, opts: CompleteOptions, patience: Patience = {}): Promise<ModelResponse> {
  const second = secondMs();
  let tries = 0;
  let paid = 0;
  let silences = 0;
  let waitedMs = 0;
  const stopClock = everySecond(second, (awakeMs) => (waitedMs += awakeMs));
  try {
    for (;;) {
      let shown = 0;
      // An answer that was given up may still have words on the way. They belong to nothing now.
      let current = true;
      try {
        return await untilStopped(provider.complete(request, {
          ...opts,
          onText: (text) => {
            if (!current) return;
            shown += text.length;
            opts.onText?.(text);
          },
          onActivity: (activity) => void (current && opts.onActivity?.(activity)),
          ...(tries ? { fresh: true, slack: 2 ** silences } : {}),
        }), opts.signal);
      } catch (err) {
        current = false;
        if (err instanceof ProviderError && err.usage) patience.onLost?.(err.usage);
        if (opts.signal?.aborted || !(err instanceof ProviderError) || !err.trouble || (isOverflow(err) && !err.waitMs)) throw err;
        // Time is counted from when things went wrong, not from when a long answer that was going well began.
        if (!tries++ || shown) waitedMs = 0;
        if (shown || err.trouble === "silent") paid++;
        if (err.trouble === "silent") silences++;
        const waitMs = Math.max(((err.waitMs ?? 0) / 1000) * second, WAITS[Math.min(tries, WAITS.length) - 1]! * second * (1 + Math.random() / 5));
        const asked = (ms: number) => span((ms / second) * 1000);
        const reach = err.trouble === "network" || err.trouble === "certificate";
        // A page in place of the provider is a hotel's sign-in page when the model answered before, and a wrong address when it never did.
        const limit = Math.min(patience.seconds ?? 900, !reach || patience.worked ? Infinity : err.trouble === "network" ? NEVER_WORKED : 0) * second;
        if (err.waitMs && waitMs > limit) throw final(err, `The provider asks to wait ${asked(waitMs)}, which is longer than this run waits. Start again after that.`);
        if (waitedMs + waitMs > limit || tries >= (MOST[err.trouble] ?? Infinity) || paid >= MOST_PAID) {
          throw final(err, [
            tries > 1 ? `Tried ${tries} times over ${asked(waitedMs)}.` : "",
            /^No connection to (localhost|127\.|\[::1\])/.test(err.message) ? "That address is on this computer: start the program that runs the model, such as Ollama or LM Studio."
            : paid >= MOST_PAID ? "No answer came through whole. A proxy or VPN between this computer and the provider may be cutting them off."
            : reach ? "Check the internet connection, and the provider's address if you set one yourself."
            : "",
          ].filter(Boolean).join(" "));
        }
        patience.onRetry?.({ line: `${err.why} Trying again in ${asked(waitMs)}.`, why: err.why, attempt: tries, waitMs, takeBack: shown }, err.trouble, err.message);
        await rest(waitMs, opts.signal);
        opts.onActivity?.({ kind: "waiting" });
      }
    }
  } finally {
    stopClock();
  }
}
