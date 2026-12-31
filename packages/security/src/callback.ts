// Callbacks: proof for the vulnerabilities whose effect never shows in the response. A blind injection or a
// server-side request makes the *target* call out. So the harness listens on an address of its own, hands out a
// fresh one for each run of a proof, and a call arriving there is the evidence. The agent's own commands cannot
// reach the listener where the scope lock is in force, so a call it logs came from outside the agent.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { EvidenceLog } from "./evidence.ts";
import type { Scope } from "./scope.ts";

export interface CallbackHit {
  token: string;
  t: string;
  /** The address the call came from. */
  from: string;
  method: string;
  path: string;
  agent: string;
  /** The start of what was sent with it. */
  body: string;
}

export interface CallbackListener {
  port: number;
  /** The address handed to the target, without a token. */
  base: string;
  /** A fresh address that nothing has seen yet. */
  mint: () => { token: string; url: string };
  hits: (token: string) => CallbackHit[];
  /** Resolves with the calls for this address as soon as there is one, or with none when the wait runs out. */
  waitFor: (token: string, ms: number, signal?: AbortSignal) => Promise<CallbackHit[]>;
  /** True when a connection to this host and port would reach the listener itself. */
  isSelf: (host: string, port: number) => boolean;
  close: () => void;
}

const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);
const BODY_KEPT = 500;
/** The placeholder a proof command carries where the target needs an address to call. */
export const CALLBACK_MARK = "{{CALLBACK}}";

const clean = (address: string | undefined) => (address ?? "unknown").replace(/^::ffff:/, "");

/**
 * Where the targets can reach this machine. The user says so when setting the scope. Without that, a listener is
 * opened only when every target is this machine itself, and only on the loopback address: keyser does not open a
 * port to the network that nobody asked for.
 */
export function callbackAddress(scope: Scope): { host: string; port: number } | undefined {
  if (scope.callback) {
    const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(scope.callback.trim());
    if (m) return { host: m[1]!, port: Number(m[2] ?? 0) };
  }
  return scope.targets.length && scope.targets.every((t) => LOCAL.has(t.host)) ? { host: "127.0.0.1", port: 0 } : undefined;
}

export async function startCallbackListener(at: { host: string; port: number }, log?: EvidenceLog): Promise<CallbackListener> {
  const seen = new Map<string, CallbackHit[]>();
  const waiting = new Map<string, (() => void)[]>();
  const local = LOCAL.has(at.host.replace(/^\[|\]$/g, "").toLowerCase());

  const onRequest = (req: IncomingMessage, done: (status: number) => void) => {
    const path = req.url ?? "/";
    const token = /^\/cb\/([a-f0-9]{16,64})(?:[/?#]|$)/.exec(path)?.[1];
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      if (size < BODY_KEPT) chunks.push(chunk);
      size += chunk.length;
    });
    req.on("error", () => done(400));
    req.on("end", () => {
      // An address nobody was given is noise from the network, not evidence.
      if (!token || !seen.has(token)) return done(404);
      const hit: CallbackHit = { token, t: new Date().toISOString(), from: clean(req.socket.remoteAddress), method: req.method ?? "GET", path: path.slice(0, 300), agent: String(req.headers["user-agent"] ?? "").slice(0, 200), body: Buffer.concat(chunks).toString("utf8").slice(0, BODY_KEPT) };
      seen.get(token)!.push(hit);
      log?.add("callback", { token, from: hit.from, method: hit.method, path: hit.path });
      for (const wake of waiting.get(token) ?? []) wake();
      waiting.delete(token);
      done(200);
    });
  };

  const server: Server = createServer((req, res) => onRequest(req, (status) => {
    res.writeHead(status, { "content-type": "text/plain", connection: "close" });
    res.end(status === 200 ? "ok\n" : "\n");
  }));
  await new Promise<void>((resolve, reject) => {
    server.once("error", (err: NodeJS.ErrnoException) => reject(new Error(`The callback listener could not open ${at.host}:${at.port || "a free port"}: ${err.code === "EADDRINUSE" ? "that port is in use" : err.message}`)));
    // On a real address the target has to get in, so it listens on every interface. For a lab on this machine, loopback only.
    server.listen(at.port, local ? "127.0.0.1" : "0.0.0.0", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const base = `http://${at.host}:${port}`;

  return {
    port,
    base,
    mint: () => {
      const token = randomBytes(12).toString("hex");
      seen.set(token, []);
      return { token, url: `${base}/cb/${token}` };
    },
    hits: (token) => [...(seen.get(token) ?? [])],
    waitFor: (token, ms, signal) =>
      new Promise((resolve) => {
        const now = seen.get(token) ?? [];
        if (now.length || ms <= 0) return resolve([...now]);
        const finish = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", finish);
          resolve([...(seen.get(token) ?? [])]);
        };
        const timer = setTimeout(finish, ms);
        signal?.addEventListener("abort", finish, { once: true });
        waiting.set(token, [...(waiting.get(token) ?? []), finish]);
      }),
    isSelf: (host, wanted) => {
      const h = host.replace(/^\[|\]$/g, "").toLowerCase();
      return wanted === port && (LOCAL.has(h) || h === at.host.replace(/^\[|\]$/g, "").toLowerCase());
    },
    close: () => {
      server.close();
      server.closeAllConnections?.();
    },
  };
}
