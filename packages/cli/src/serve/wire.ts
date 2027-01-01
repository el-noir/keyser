// The program's side of the app protocol: requests in on standard input, replies and events out on standard output.
import { lineReader, toLine } from "@agent-harness/protocol/lines.ts";
import type { ChatEvent, Request } from "@agent-harness/protocol/messages.ts";
import { plainly } from "./damaged.ts";

export type Handlers<M> = { [K in keyof M]: (params: M[K] extends { params: infer P } ? P : never) => Promise<M[K] extends { result: infer R } ? R : never> | (M[K] extends { result: infer R } ? R : never) };

export interface Wire<E = ChatEvent> {
  emit: (event: E) => void;
  /** Resolves when the app closes its end. */
  closed: Promise<void>;
}

/** Answers requests until standard input ends. Standard output belongs to the protocol from here on. */
export function serve<M, E = ChatEvent>(handlers: Handlers<M>): Wire<E> {
  const write = process.stdout.write.bind(process.stdout);
  // Anything else that prints would break the line format, so it goes where the app keeps its log.
  process.stdout.write = ((text: string | Uint8Array) => process.stderr.write(text)) as typeof process.stdout.write;
  // An app that went away without closing its end cannot be written to. Its end closing is what stops the program, after
  // it has saved, so a write that fails on the way there must not stop it first.
  process.stdout.on("error", () => {});
  const send = (message: unknown) => {
    try {
      write(toLine(message));
    } catch {
      // As above.
    }
  };
  const read = lineReader<Request>(async ({ id, method, params }) => {
    if (typeof id !== "number") return;
    // Asked by whoever started this program when it owes an answer, to see whether it still takes anything in.
    if (method === "ping") return send({ id, result: null });
    try {
      const handler = Object.hasOwn(handlers as object, method) ? (handlers as Record<string, (p: unknown) => unknown>)[method] : undefined;
      if (!handler) throw new Error(`This version of keyser does not know "${method}".`);
      send({ id, result: (await handler(params)) ?? null });
    } catch (e) {
      send({ id, error: plainly(e instanceof Error ? e.message : String(e)) });
    }
  });
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => read(String(chunk)));
  return {
    emit: (event) => send({ event }),
    closed: new Promise((resolve) => {
      process.stdin.once("end", resolve);
      process.stdin.once("close", resolve);
    }),
  };
}
