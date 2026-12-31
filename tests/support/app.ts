// Drives `keyser serve` the way the desktop app does: requests in, replies and events out.
import { lineReader, toLine } from "../../packages/protocol/src/lines.ts";
import type { AccountEvent, AskView, ChatEvent, FromEngine, Item } from "../../packages/protocol/src/messages.ts";
import type { desk } from "./keyser.ts";

const WAIT_MS = 15_000;

export function app(d: ReturnType<typeof desk>, args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawn(d.argv(["serve", ...args]), { cwd: d.project, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: d.env(env) });
  const events: (ChatEvent | AccountEvent)[] = [];
  const replies = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let wake: (() => void)[] = [];
  let id = 0;
  const read = lineReader<FromEngine>((m) => {
    if ("event" in m) events.push(m.event);
    else if ("error" in m) replies.get(m.id)?.reject(new Error(m.error));
    else replies.get(m.id)?.resolve(m.result);
    for (const w of wake.splice(0)) w();
  });
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) read(decoder.decode(chunk, { stream: true }));
  })();
  let log = "";
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of proc.stderr) log += decoder.decode(chunk, { stream: true });
  })();
  /** A wait that never ends says nothing, so each one gives up and tells what had happened until then. */
  const within = <T>(what: string, wait: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout>;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`No ${what} from "serve ${args.join(" ")}" in ${WAIT_MS / 1000} seconds. Exit code: ${proc.exitCode}. Events: ${events.map((e) => (e.type === "failed" ? `failed (${e.message})` : e.type)).join(", ")}. Log: ${log.slice(-2000)}`));
        proc.kill();
      }, WAIT_MS);
    });
    return Promise.race([wait, late]).finally(() => clearTimeout(timer));
  };
  let seen = 0;
  return {
    events,
    items: () => events.flatMap((e): Item[] => (e.type === "item" ? [e.item] : [])),
    call: <T = unknown>(method: string, params?: unknown) =>
      within(`answer to ${method}`, new Promise<T>((resolve, reject) => {
        replies.set(++id, { resolve: resolve as (v: unknown) => void, reject });
        proc.stdin.write(toLine({ id, method, params }));
        proc.stdin.flush();
      })),
    /** The next event of a type that has not been waited for yet. */
    async next<K extends ChatEvent["type"]>(type: K): Promise<Extract<ChatEvent, { type: K }>> {
      for (;;) {
        const at = events.findIndex((e, i) => i >= seen && e.type === type);
        if (at >= 0) {
          seen = at + 1;
          return events[at] as Extract<ChatEvent, { type: K }>;
        }
        await within(`"${type}" event`, new Promise<void>((resolve) => wake.push(resolve)));
      }
    },
    async asked(): Promise<AskView> {
      return (await this.next("ask")).ask;
    },
    async close() {
      proc.stdin.end();
      return within("end", proc.exited);
    },
  };
}
