// The program's side of the app protocol: requests in on standard input, replies and events out on standard output.
import { lineReader, toLine } from "@agent-harness/protocol/lines.ts";
import type { ChatEvent, Request } from "@agent-harness/protocol/messages.ts";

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
  const send = (message: unknown) => void write(toLine(message));
  const read = lineReader<Request>(async ({ id, method, params }) => {
    try {
      const handler = Object.hasOwn(handlers as object, method) ? (handlers as Record<string, (p: unknown) => unknown>)[method] : undefined;
      if (!handler) throw new Error(`This version of keyser does not know "${method}".`);
      send({ id, result: (await handler(params)) ?? null });
    } catch (e) {
      send({ id, error: e instanceof Error ? e.message : String(e) });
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
