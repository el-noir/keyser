// Reading an answer as it streams in, for every wire: one request, one answer. What goes wrong on the way comes out as
// one ProviderError that says what it was (errors.ts). Asking again is the loop's business (loop/ask.ts).
import { networkInterfaces } from "node:os";
import { ProviderError, type CompleteOptions } from "../types.ts";
import { connectionError, cutShort, dropped, refusal, refusalIn, trouble } from "./errors.ts";

/** How long one second of waiting lasts. Tests make it shorter; every limit below is counted in these. */
export const secondMs = () => Number(process.env.KEYSER_BACKOFF_MS) || 1000;

/**
 * Calls `tick` about once a second with the time the computer was awake since the last call, and whether it slept in
 * between. A closed laptop has not been waiting for anything. Returns the function that stops it.
 */
export function everySecond(second: number, tick: (awakeMs: number, slept: boolean) => void): () => void {
  let last = Date.now();
  const timer = setInterval(() => {
    const gap = Date.now() - last;
    last += gap;
    tick(Math.min(Math.max(gap, 0), Math.max(3 * second, 500)), gap > Math.max(30 * second, 1000));
  }, second);
  return () => clearInterval(timer);
}

/**
 * Where the answer is: still being thought about (which can go without a sound for minutes), being written, or
 * complete but for the last words of the stream, such as the token counts.
 */
export type Phase = "thinking" | "writing" | "complete";

/** Seconds of silence after which the answer is given up, from a server elsewhere and from one on this machine. */
const SILENCE: Record<Phase, [number, number]> = {
  // A local model may read a long prompt for many minutes first, and there is no connection to it that could drop.
  thinking: [600, 3600],
  writing: [120, 900],
  complete: [10, 10],
};
/** The same once the connection is probably dead: the computer slept, or its address on the network is gone. */
const SUSPECT = 20;

/** Names and addresses of this machine and of the network it is in. */
export const isLocal = (host: string) => /^([\w-]+|.*\.(localhost|local|internal|lan)|(127|10|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.[\d.]+|0\.0\.0\.0|\[(::1|f[cd][\da-f:]+)\])$/i.test(host);
const ownAddresses = () => Object.values(networkInterfaces()).flatMap((list) => (list ?? []).filter((a) => !a.internal && a.family === "IPv4").map((a) => a.address));

/** Ends a request over which nothing has come for too long. */
export class Watch {
  phase: Phase = "thinking";
  private quietMs = 0;
  private suspect = false;
  private from: string[];
  readonly end: () => void;

  constructor(private stop: (why: ProviderError) => void, private host: string, private slack: number, private second: number, private addresses = ownAddresses) {
    this.from = addresses();
    this.end = everySecond(second, (awakeMs, slept) => this.tick(awakeMs, slept));
  }

  heard(): void {
    this.quietMs = 0;
    this.suspect = false;
  }

  private tick(awakeMs: number, slept: boolean): void {
    this.quietMs += awakeMs;
    const local = isLocal(this.host);
    if (!local) {
      const before = this.from;
      this.from = this.addresses();
      if (slept || before.some((a) => !this.from.includes(a))) {
        this.suspect = true;
        this.quietMs = 0;
      }
    }
    const seconds = this.suspect ? SUSPECT : SILENCE[this.phase][local ? 1 : 0] * this.slack;
    if (this.quietMs < seconds * this.second) return;
    if (this.suspect) return this.stop(trouble("network", `The connection to ${this.host} did not survive the computer going to sleep or changing networks`));
    const span = seconds >= 120 ? `${Math.round(seconds / 60)} minutes` : `${seconds} seconds`;
    this.stop(trouble("silent", `No data from the model for ${span}`, { why: `Nothing has come from the model for ${span}.` }));
  }
}

const parse = (text: string): Record<string, unknown> | undefined => {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Takes an event stream as it comes, in pieces that end anywhere, and hands over each JSON object in it. Comments,
 * event names and words that are no JSON, which servers send to keep a connection open, are passed over. An object
 * that cannot be read is an error and is never skipped: what it held would be missing from the middle of the answer.
 */
export function eventReader(onObject: (object: Record<string, unknown>) => void): { push: (text: string) => void; end: () => void; done: () => boolean } {
  let rest = "";
  let held: string[] = [];
  let done = false;
  const flush = () => {
    const text = held.splice(0).join("\n");
    if (text.trim() === "[DONE]") done = true;
    if (!text.includes("{")) return;
    const object = parse(text);
    if (!object) throw trouble("damaged", `Part of the model's answer could not be read: ${text.slice(0, 200)}`);
    onObject(object);
  };
  const line = (text: string) => {
    if (!text) return flush();
    // Some servers write an error into the stream as it is, without the "data:" in front.
    const payload = text.startsWith("data:") ? text.slice(5).trim() : text.startsWith('{"error"') ? text : undefined;
    if (payload === undefined) return;
    held.push(payload);
    // One object to a line is what providers send, and some leave out the empty line that should follow.
    if (held.length === 1 && (payload === "[DONE]" || (payload.endsWith("}") && parse(payload)))) flush();
  };
  return {
    push: (text) => {
      // A lone \r at the very end may be the first half of a \r\n, so it waits for what follows.
      const lines = (rest + text).split(/\r\n|\n|\r(?!$)/);
      rest = lines.pop()!;
      for (const l of lines) line(l);
    },
    end: () => {
      line(rest.replace(/\r$/, ""));
      rest = "";
      flush();
    },
    done: () => done,
  };
}

/** An answer that held no event at all: an error in the body of a "200 OK", or something that is not the provider. */
function notAStream(body: string, host: string): ProviderError {
  const object = parse(body);
  if (object?.error) return refusalIn(object.error, `Error from ${host}`);
  if (/^\s*</.test(body)) return trouble("certificate", `${host} answered with a web page and not with a model's answer. A network that wants you to sign in first does that, and so does a wrong API address`, { why: `Something other than the model answers at ${host}.` });
  return body.trim() ? trouble("server", `${host} did not answer with an event stream: ${body.slice(0, 200)}`) : cutShort();
}

/**
 * Sends one request with `open` and calls `onEvent` with each object of the answer. What `onEvent` returns says where
 * the answer is from then on, which decides how long a silence may last. Once it is "complete", nothing that happens
 * to the connection can take the answer away. Resolves with whether the stream said it was done.
 */
export async function readStream(url: string, opts: CompleteOptions & { secondMs?: number }, open: (signal: AbortSignal) => Promise<Response>, onEvent: (data: Record<string, unknown>) => Phase | "done" | void): Promise<boolean> {
  opts.signal?.throwIfAborted();
  const at = new URL(url);
  const ctl = new AbortController();
  const onAbort = () => ctl.abort(opts.signal!.reason);
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  // Waited for beside everything else, so that the end of the request is never up to whoever holds the connection.
  const stopped = new Promise<never>((_, reject) => ctl.signal.addEventListener("abort", () => reject(ctl.signal.reason as Error), { once: true }));
  stopped.catch(() => {});
  const watch = new Watch((why) => ctl.abort(why), at.hostname, opts.slack ?? 1, opts.secondMs ?? secondMs());
  const host = at.host;
  let events = 0;
  let head = "";
  let done = false;
  try {
    const res = await Promise.race([open(ctl.signal), stopped]).catch((err: unknown) => {
      throw connectionError(err, host);
    });
    if (!res.ok || !res.body) {
      const text = (await Promise.race([res.text().catch(() => ""), stopped])).slice(0, 2000);
      const error = (parse(text)?.error ?? {}) as { code?: unknown; type?: unknown };
      throw refusal(`HTTP ${res.status} from ${host}: ${text}`, { status: res.status, code: [error.code, error.type].filter((c) => typeof c === "string").join(" "), text, headers: res.headers });
    }
    const reader = eventReader((data) => {
      events++;
      const next = onEvent(data);
      if (next === "done") done = true;
      else if (next) watch.phase = next;
    });
    const decoder = new TextDecoder();
    const body = res.body.getReader();
    while (!done && !reader.done()) {
      const { done: over, value } = await Promise.race([body.read(), stopped]).catch((err: unknown) => {
        throw dropped(err, host);
      });
      if (over) break;
      watch.heard();
      const text = decoder.decode(value, { stream: true });
      if (!events && head.length < 2000) head += text;
      reader.push(text);
    }
    if (!done) reader.end();
    done ||= reader.done();
    // A server may keep the connection open after the answer. Nobody waits for that.
    void body.cancel().catch(() => {});
    if (!events && !done) throw notAStream(head, host);
    return done;
  } catch (err) {
    if (opts.signal?.aborted) throw opts.signal.reason;
    if (watch.phase === "complete" || done) return done;
    // The watch's own words, where it was the watch that ended it.
    throw ctl.signal.aborted ? ctl.signal.reason : err;
  } finally {
    watch.end();
    opts.signal?.removeEventListener("abort", onAbort);
    // Whatever is still open belongs to an answer that is over or given up.
    ctl.abort(new Error("the request is over"));
  }
}

export interface StreamRequest {
  url: string;
  /** Or a function that makes them, for a sign-in whose token may have to be renewed first. */
  headers: Record<string, string> | (() => Promise<Record<string, string>>);
  body: unknown;
}

/** A sign-in service that is down for a moment is no reason to end the work. Being signed out is. */
export async function freshToken(token: () => Promise<string>): Promise<string> {
  try {
    return await token();
  } catch (err) {
    if (err instanceof Error && /^Could not refresh|timed out/.test(err.message)) throw trouble("busy", err.message, { why: "The sign-in could not be renewed just now." });
    throw err;
  }
}

/** What every request is sent with. The runtime sets no limit of its own: the watch knows better. */
export const sending = (opts: CompleteOptions) => ({ timeout: false, ...(opts.fresh ? { keepalive: false } : {}) }) as RequestInit;

/** POSTs a JSON body and reads the answer, for the wires that are plain `fetch`. */
export const streamSse = (request: StreamRequest, opts: CompleteOptions & { secondMs?: number }, onEvent: (data: Record<string, unknown>) => Phase | "done" | void): Promise<boolean> =>
  readStream(request.url, opts, async (signal) => fetch(request.url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream", ...(typeof request.headers === "function" ? await request.headers() : request.headers) },
    body: JSON.stringify(request.body),
    signal,
    ...sending(opts),
  }), onEvent);
