// The scope lock. Every connection a command or the browser makes during an engagement comes through this proxy,
// which lets it out only when the host is a target of the engagement, inside its dates. Anything else is refused
// and written down. It also holds the request rate under the engagement's limit, by slowing requests, not dropping them.
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EvidenceLog } from "./evidence.ts";
import { inScope, type Scope } from "./scope.ts";

const HEAD_LIMIT = 64 * 1024;

export interface ScopeProxy {
  /** A unix socket, for the bridge inside the command sandbox. Undefined on Windows. */
  socket: string | undefined;
  /** The same proxy on this machine's loopback, for the browser. */
  port: number;
  /** Requests let through and refused since it started. */
  counts: () => { allowed: number; blocked: number };
  close: () => void;
}

interface Request {
  method: string;
  host: string;
  port: number;
  /** For plain HTTP: the address asked for. A tunnel's contents are encrypted and not seen. */
  url?: string;
  /** What to send upstream in place of the original request head, for plain HTTP. */
  forward?: Buffer;
}

/** Reads the request line and headers of a proxy request. Undefined when it is not one. */
export function parseHead(head: string): Request | undefined {
  const [line = "", ...headers] = head.split("\r\n");
  const [method, target, version] = line.split(" ");
  if (!method || !target || !version?.startsWith("HTTP/")) return undefined;
  if (method.toUpperCase() === "CONNECT") {
    const at = target.lastIndexOf(":");
    const port = Number(target.slice(at + 1));
    if (at < 1 || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
    return { method: "CONNECT", host: target.slice(0, at).replace(/^\[|\]$/g, ""), port };
  }
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:") return undefined;
  // One request per connection, so every request is checked and written down.
  const kept = headers.filter((h) => h && !/^(proxy-connection|connection|proxy-authorization):/i.test(h));
  const forward = Buffer.from([`${method} ${url.pathname}${url.search} ${version}`, ...kept, "Connection: close", "", ""].join("\r\n"));
  return { method: method.toUpperCase(), host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 80), url: `${url.origin}${url.pathname}${url.search}`, forward };
}

/** `deny` names connections that are refused even inside the scope, with the reason: the harness's own callback listener, which only a target may call. */
export async function startScopeProxy(scope: () => Scope, log?: EvidenceLog, deny?: (host: string, port: number) => string | undefined): Promise<ScopeProxy> {
  let allowed = 0;
  let blocked = 0;
  // Each request takes the next free slot; slots are 1/rate apart.
  let nextSlot = 0;
  const waitForSlot = () => {
    const gap = 1000 / Math.max(1, scope().ratePerSecond);
    const now = Date.now();
    nextSlot = Math.max(now, nextSlot + gap);
    return nextSlot > now ? new Promise<void>((r) => setTimeout(r, nextSlot - now)) : Promise.resolve();
  };

  const refuse = (client: Socket, status: string, why: string) => {
    client.end(`HTTP/1.1 ${status}\r\nContent-Type: text/plain; charset=utf-8\r\nX-Scope-Lock: blocked\r\nConnection: close\r\n\r\nBlocked by the scope lock: ${why}. Only the engagement's targets can be reached.\n`);
  };

  const handle = (client: Socket) => {
    let buffered = Buffer.alloc(0);
    client.on("error", () => client.destroy());
    const onData = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf("\r\n\r\n");
      if (end < 0) {
        if (buffered.length > HEAD_LIMIT) client.destroy();
        return;
      }
      client.off("data", onData);
      client.pause();
      const request = parseHead(buffered.subarray(0, end).toString("latin1"));
      const rest = buffered.subarray(end + 4);
      if (!request) return refuse(client, "400 Bad Request", "this is a proxy for HTTP and HTTPS, and the request was neither");
      const denied = deny?.(request.host, request.port);
      const verdict = denied ? { ok: false, why: denied } : inScope(scope(), request.host, request.port);
      const what = { method: request.method, host: request.host, port: request.port, ...(request.url ? { url: request.url } : {}) };
      if (!verdict.ok) {
        blocked++;
        log?.add("blocked", { ...what, why: verdict.why });
        return refuse(client, "403 Forbidden", verdict.why!);
      }
      void waitForSlot().then(() => {
        if (client.destroyed) return;
        allowed++;
        log?.add("request", what);
        const upstream = connect({ host: request.host, port: request.port });
        const drop = () => { client.destroy(); upstream.destroy(); };
        upstream.on("error", (err) => {
          if (!upstream.connecting && client.bytesWritten) return drop();
          client.end(`HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nThe target ${request.host}:${request.port} could not be reached: ${err.message}\n`);
        });
        client.on("error", drop);
        upstream.on("connect", () => {
          if (request.method === "CONNECT") client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          else upstream.write(request.forward!);
          if (rest.length) upstream.write(rest);
          client.pipe(upstream);
          upstream.pipe(client);
          client.resume();
        });
      });
    };
    client.on("data", onData);
  };

  const listen = (server: Server, where: string | { port: number; host: string }) =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      if (typeof where === "string") server.listen(where, () => resolve());
      else server.listen(where.port, where.host, () => resolve());
    });

  const tcp = createServer(handle);
  await listen(tcp, { port: 0, host: "127.0.0.1" });
  const address = tcp.address();
  const port = typeof address === "object" && address ? address.port : 0;

  let dir: string | undefined;
  let unix: Server | undefined;
  if (process.platform !== "win32") {
    dir = mkdtempSync(join(tmpdir(), "scope-"));
    unix = createServer(handle);
    await listen(unix, join(dir, "proxy.sock"));
  }
  return {
    socket: dir && join(dir, "proxy.sock"),
    port,
    counts: () => ({ allowed, blocked }),
    close: () => {
      tcp.close();
      unix?.close();
      if (dir) rmSync(dir, { recursive: true, force: true });
    },
  };
}
