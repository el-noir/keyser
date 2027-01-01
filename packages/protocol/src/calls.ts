// The asking side of a `keyser serve` program: numbered requests, the answer to each, and a watch on whether the
// program still answers at all. Used by the desktop app for the programs it starts, and by the hub for its own.
import { lineReader, toLine } from "./lines.ts";

/** How often a program that owes an answer is looked at. */
const BEAT_MS = 5000;

export interface Calls {
  /** Asks for something. `first` is given the result the moment it is read, before anything that was printed after it. */
  call: (method: string, params?: unknown, first?: (result: unknown) => void) => Promise<unknown>;
  /** Takes what the program printed, in whatever pieces it came. */
  read: (chunk: string) => void;
  /** True while the program is known to be busy, so that it is watched without a request being open. */
  busy: (on: boolean) => void;
  /** Requests that are waiting for their answer, by name. */
  open: () => string[];
  /** The program is gone. Everything still waiting fails with this, and so does everything asked from here on. */
  end: (why: string) => void;
}

/**
 * `onQuiet` is told how long the program has not said anything although it was asked to, at every look, and 0 once it
 * is heard from again. The time is counted in looks and not read from the clock: a computer that slept in between has
 * not been waiting.
 */
export function calls<E>(to: { write: (line: string) => void; onEvent: (event: E) => void; odd?: (line: string) => void; onQuiet?: (ms: number) => void; beatMs?: number }): Calls {
  const beat = to.beatMs ?? BEAT_MS;
  const waiting = new Map<number, { method: string; resolve: (value: unknown) => void; reject: (e: Error) => void; first?: (result: unknown) => void }>();
  let count = 0;
  let ended = "";
  let busy = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  /** Set while the question "are you there" is out. */
  let asked = false;
  let missed = 0;

  const write = (message: unknown) => {
    try {
      to.write(toLine(message));
    } catch {
      // It has just ended. Hearing of that is what fails everything that waits.
    }
  };
  const look = () => {
    if (asked) return to.onQuiet?.(++missed * beat);
    asked = true;
    write({ id: 0, method: "ping" });
  };
  const watch = () => {
    const wanted = !ended && to.onQuiet !== undefined && (busy || waiting.size > 0);
    if (wanted) timer ??= setInterval(look, beat);
    else if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
      asked = false;
      missed = 0;
    }
  };
  const heard = () => {
    asked = false;
    if (!missed) return;
    missed = 0;
    to.onQuiet?.(0);
  };
  const read = lineReader<{ id: number; result?: unknown; error?: string } | { event: E }>((message) => {
    if ("event" in message) return to.onEvent(message.event);
    const call = waiting.get(message.id);
    // An answer nobody waits for any more, or the one to "are you there". Being heard from was the point of that.
    if (!call) return;
    waiting.delete(message.id);
    watch();
    if (typeof message.error === "string") return call.reject(new Error(message.error));
    try {
      call.first?.(message.result);
    } finally {
      call.resolve(message.result);
    }
  }, to.odd);

  return {
    call: (method, params, first) => {
      if (ended) return Promise.reject(new Error(ended));
      return new Promise((resolve, reject) => {
        const id = ++count;
        waiting.set(id, { method, resolve, reject, ...(first ? { first } : {}) });
        watch();
        write({ id, method, params });
      });
    },
    read: (chunk) => {
      heard();
      read(chunk);
    },
    busy: (on) => {
      busy = on;
      watch();
    },
    open: () => [...waiting.values()].map((w) => w.method),
    end: (why) => {
      if (ended) return;
      ended = why || "The Keyser engine is not running.";
      watch();
      const left = [...waiting.values()];
      waiting.clear();
      for (const { reject } of left) reject(new Error(ended));
    },
  };
}
