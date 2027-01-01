// A small Model Context Protocol client: enough to start a server, list its tools and call one. It speaks the two
// standard transports, a local program over stdin/stdout and a remote server over HTTP. Sign-in flows for remote
// servers are not here; a remote server is reached with the headers its entry gives.
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { imageMime, MAX_IMAGE_BYTES } from "@agent-harness/core/tools/files.ts";
import type { ImagePart } from "@agent-harness/core/types.ts";

/** The newest protocol revision this client was written against. A server may answer with an older one. */
export const PROTOCOL_VERSION = "2025-11-25";

export interface StdioServer {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}
export interface HttpServer {
  url: string;
  headers?: Record<string, string>;
}
export type McpServer = StdioServer | HttpServer;
export const isHttp = (server: McpServer): server is HttpServer => typeof (server as HttpServer).url === "string";

export interface McpTool {
  name: string;
  description: string;
  schema: unknown;
}

export interface McpResult {
  text: string;
  images: ImagePart[];
  isError: boolean;
}

export class McpError extends Error {}
/** The server no longer knows this client, and did nothing with the request. */
export class SessionLost extends McpError {}

/** Keeps a list of the programs that must not outlive this one, by the process group they lead. */
export interface Watch {
  add(pid: number, gently: boolean): void;
  drop(pid: number): void;
}

type Json = Record<string, unknown>;
interface Transport {
  /** Sends one message. `wantsReply` is false for notifications. */
  send(message: Json, wantsReply: boolean, signal?: AbortSignal): Promise<void>;
  close(): void;
  /** Extra words for an error, such as what the program printed before it died. */
  detail(): string;
}

type Env = Record<string, string | undefined>;

/** Replaces ${NAME} with the environment's value, so a token can stay out of the config file. */
export function expand(value: string, env: Env): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => env[name] ?? "");
}

/** How to start `command` on this system. Windows cannot start a .cmd or .bat (which is what npx is) without its shell. */
export function spawnPlan(command: string, args: string[], platform: string = process.platform, which: (name: string) => string | null = Bun.which): { file: string; args: string[]; shell: boolean } {
  if (platform !== "win32") return { file: command, args, shell: false };
  const found = which(command) ?? command;
  if (!/\.(cmd|bat)$/i.test(found)) return { file: found, args, shell: false };
  const quote = (s: string) => (/[\s"&|<>^()]/.test(s) ? `"${s.replaceAll('"', '\\"')}"` : s);
  return { file: quote(found), args: args.map(quote), shell: true };
}

/** How long what a helper program left behind has to end by itself. */
const LAST_WORDS_MS = 2000;

/**
 * Starts a helper program in a group of its own. Many are started by a launcher such as npx, so the whole group counts
 * and not only its first program: `end` ends all of it, and what is left of it when that program ends by itself goes too.
 */
export function startHelper(plan: { file: string; args: string[]; shell: boolean }, options: SpawnOptions, watch?: Watch): { child: ChildProcess; end: () => void } {
  const windows = process.platform === "win32";
  const child = spawn(plan.file, plan.args, { ...options, stdio: ["pipe", "pipe", "pipe"], shell: plan.shell, windowsHide: true, detached: !windows });
  const { pid } = child;
  let over = !pid;
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid!, name);
      return true;
    } catch {
      return false; // Nothing is left of it.
    }
  };
  if (pid) watch?.add(pid, true);
  child.on("exit", () => {
    if (over) return;
    // From here on the number is this group's only for as long as somebody is left in it.
    over = true;
    if (windows || !signal("SIGTERM")) return watch?.drop(pid!);
    setTimeout(() => {
      signal("SIGKILL");
      watch?.drop(pid!);
    }, LAST_WORDS_MS).unref();
  });
  const end = () => {
    if (over) return;
    if (windows) spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill());
    else signal("SIGTERM");
  };
  return { child, end };
}

class StdioTransport implements Transport {
  private child: ChildProcess;
  private end: () => void;
  private buffer = "";
  private errors = "";
  private ended: string | undefined;

  constructor(server: StdioServer, env: Env, onMessage: (message: Json) => void, onEnd: (why: string) => void, watch?: Watch) {
    const plan = spawnPlan(expand(server.command, env), (server.args ?? []).map((a) => expand(a, env)));
    const childEnv: Env = { ...env };
    for (const [key, value] of Object.entries(server.env ?? {})) childEnv[key] = expand(value, env);
    ({ child: this.child, end: this.end } = startHelper(plan, { cwd: server.cwd, env: childEnv as NodeJS.ProcessEnv }, watch));
    this.child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      this.buffer += chunk;
      for (let nl = this.buffer.indexOf("\n"); nl >= 0; nl = this.buffer.indexOf("\n")) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line) continue;
        try {
          onMessage(JSON.parse(line) as Json);
        } catch {
          // A server that prints something else on stdout is broken, but one stray line should not end the session.
        }
      }
    });
    this.child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { this.errors = (this.errors + chunk).slice(-2000); });
    this.child.stdin!.on("error", () => {});
    const end = (why: string) => {
      if (this.ended) return;
      this.ended = why;
      onEnd(why);
    };
    this.child.on("error", (err) => end((err as NodeJS.ErrnoException).code === "ENOENT" ? `the program "${server.command}" was not found` : err.message));
    this.child.on("exit", (code, signal) => end(code === null ? `the server was stopped (${signal})` : `the server exited with code ${code}`));
  }

  async send(message: Json): Promise<void> {
    if (this.ended) throw new McpError(this.ended);
    this.child.stdin!.write(JSON.stringify(message) + "\n");
  }

  close(): void {
    this.ended ??= "closed";
    this.child.stdin!.end();
    this.end();
  }

  detail(): string {
    const last = this.errors.trim().split("\n").slice(-4).join("\n");
    return last ? `\nIt printed:\n${last}` : "";
  }
}

class HttpTransport implements Transport {
  private sessionId: string | undefined;
  private version: string | undefined;
  private abort = new AbortController();

  constructor(private server: HttpServer, private env: Env, private onMessage: (message: Json) => void, private fetcher: typeof fetch) {}

  setVersion(version: string): void {
    this.version = version;
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    for (const [key, value] of Object.entries(this.server.headers ?? {})) headers[key.toLowerCase()] = expand(value, this.env);
    if (this.sessionId) headers["mcp-session-id"] = this.sessionId;
    if (this.version) headers["mcp-protocol-version"] = this.version;
    return headers;
  }

  async send(message: Json, wantsReply: boolean, signal?: AbortSignal): Promise<void> {
    const known = this.sessionId !== undefined;
    const response = await this.fetcher(this.server.url, { method: "POST", headers: this.headers(), body: JSON.stringify(message), signal: signal ? AbortSignal.any([signal, this.abort.signal]) : this.abort.signal });
    const session = response.headers.get("mcp-session-id");
    if (session) this.sessionId = session;
    if (!response.ok) {
      const body = (await response.text().catch(() => "")).slice(0, 300);
      // This is how a server says that it was started anew since. Many say 400 where the protocol has 404.
      if (known && (response.status === 404 || (response.status === 400 && /session/i.test(body)))) throw new SessionLost("the server has ended the session");
      const hint = response.status === 401 || response.status === 403 ? " The server wants a sign-in or token: add it under \"headers\" in the server's entry." : "";
      throw new McpError(`the server answered HTTP ${response.status}.${hint}${body ? ` ${body}` : ""}`);
    }
    if (!wantsReply || response.status === 202) {
      await response.body?.cancel().catch(() => {});
      return;
    }
    const type = response.headers.get("content-type") ?? "";
    if (type.includes("text/event-stream")) {
      // The reply arrives as server-sent events, possibly after other messages. Read on without holding up the caller.
      const noAnswer = () => this.onMessage({ id: message.id, error: { message: "the server closed the connection before it answered" } });
      void this.readEvents(response).then(noAnswer, noAnswer);
      return;
    }
    const data = (await response.json()) as Json | Json[];
    for (const item of Array.isArray(data) ? data : [data]) this.onMessage(item);
  }

  private async readEvents(response: Response): Promise<void> {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer = (buffer + decoder.decode(value, { stream: true })).replaceAll("\r\n", "\n");
      for (let gap = buffer.indexOf("\n\n"); gap >= 0; gap = buffer.indexOf("\n\n")) {
        const event = buffer.slice(0, gap);
        buffer = buffer.slice(gap + 2);
        const data = event.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
        if (!data) continue;
        try {
          this.onMessage(JSON.parse(data) as Json);
        } catch {
          // Not a message; skip it.
        }
      }
    }
  }

  close(): void {
    if (this.sessionId) void this.fetcher(this.server.url, { method: "DELETE", headers: this.headers() }).catch(() => {});
    this.abort.abort();
  }

  detail(): string {
    return "";
  }
}

export interface McpClientOptions {
  env?: Env;
  fetch?: typeof fetch;
  /** How long a request may take before it is given up, in milliseconds. */
  timeoutMs?: number;
  clientVersion?: string;
  watch?: Watch;
}

/** One connected server. */
export class McpClient {
  private transport: Transport | undefined;
  private nextId = 1;
  private pending = new Map<number, { resolve: (result: Json) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private dead: string | undefined;
  /** The server said that its tools are not the ones it listed before. */
  changed = false;
  /** What the server said about itself when it connected. */
  serverName = "";
  instructions = "";

  constructor(private server: McpServer, private options: McpClientOptions = {}) {}

  /** Whether there is a server at the other end. */
  get gone(): boolean {
    return this.dead !== undefined;
  }

  private onMessage = (message: Json): void => {
    if (message.method === "notifications/tools/list_changed") this.changed = true;
    if (typeof message.id === "number" && ("result" in message || "error" in message)) {
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      clearTimeout(waiting.timer);
      const error = message.error as { message?: string } | undefined;
      if (error) waiting.reject(new McpError(error.message ?? "the server refused the request"));
      else waiting.resolve((message.result ?? {}) as Json);
      return;
    }
    // A request from the server. This client offers it nothing beyond a ping.
    if (message.id !== undefined && typeof message.method === "string") {
      const reply = message.method === "ping" ? { result: {} } : { error: { code: -32601, message: `keyser does not support ${message.method}` } };
      void this.transport?.send({ jsonrpc: "2.0", id: message.id, ...reply }, false).catch(() => {});
    }
  };

  private fail(why: string): void {
    this.dead = why;
    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(new McpError(why + (this.transport?.detail() ?? "")));
    }
    this.pending.clear();
  }

  private request(method: string, params: Json, signal?: AbortSignal, timeoutMs = this.options.timeoutMs ?? 60_000): Promise<Json> {
    if (this.dead) return Promise.reject(new McpError(this.dead + (this.transport?.detail() ?? "")));
    if (signal?.aborted) return Promise.reject(new McpError("interrupted"));
    const id = this.nextId++;
    const given = new AbortController();
    return new Promise<Json>((resolve, reject) => {
      const done = () => signal?.removeEventListener("abort", onAbort);
      const timer = setTimeout(() => {
        this.pending.delete(id);
        done();
        given.abort();
        void this.notify("notifications/cancelled", { requestId: id, reason: "timed out" });
        reject(new McpError(`no answer to ${method} after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      const onAbort = () => {
        clearTimeout(timer);
        this.pending.delete(id);
        given.abort();
        void this.notify("notifications/cancelled", { requestId: id, reason: "interrupted" });
        reject(new McpError("interrupted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, { resolve: (r) => { done(); resolve(r); }, reject: (e) => { done(); reject(e); }, timer });
      this.transport!.send({ jsonrpc: "2.0", id, method, params }, true, given.signal).catch((err: unknown) => {
        if (err instanceof SessionLost) this.dead = err.message;
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        done();
        reject(err instanceof McpError ? err : new McpError(err instanceof Error ? err.message : String(err)));
      });
    });
  }

  private async notify(method: string, params: Json = {}): Promise<void> {
    // Nothing hangs on the answer to one, so a server that gives none does not hold up the work.
    await this.transport?.send({ jsonrpc: "2.0", method, params }, false, AbortSignal.timeout(Math.min(this.options.timeoutMs ?? 5000, 5000))).catch(() => {});
  }

  async connect(): Promise<void> {
    const env = this.options.env ?? process.env;
    let http: HttpTransport | undefined;
    if (isHttp(this.server)) this.transport = http = new HttpTransport(this.server, env, this.onMessage, this.options.fetch ?? fetch);
    else this.transport = new StdioTransport(this.server, env, this.onMessage, (why) => this.fail(why), this.options.watch);
    const hello = await this.request("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "keyser", version: this.options.clientVersion ?? "0" } }, undefined, Math.min(this.options.timeoutMs ?? 30_000, 30_000));
    if (typeof hello.protocolVersion === "string") http?.setVersion(hello.protocolVersion);
    this.serverName = String((hello.serverInfo as Json | undefined)?.name ?? "");
    this.instructions = typeof hello.instructions === "string" ? hello.instructions : "";
    await this.notify("notifications/initialized");
  }

  async listTools(): Promise<McpTool[]> {
    this.changed = false;
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const result = await this.request("tools/list", cursor ? { cursor } : {});
      for (const tool of (result.tools as Json[] | undefined) ?? []) {
        if (typeof tool.name !== "string") continue;
        tools.push({ name: tool.name, description: String(tool.description ?? tool.title ?? ""), schema: tool.inputSchema ?? { type: "object" } });
      }
      cursor = typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return tools;
  }

  async callTool(name: string, args: Json, signal?: AbortSignal): Promise<McpResult> {
    const result = await this.request("tools/call", { name, arguments: args }, signal, this.options.timeoutMs ?? 120_000);
    const parts: string[] = [];
    const images: ImagePart[] = [];
    for (const block of (result.content as Json[] | undefined) ?? []) {
      if (block.type === "text") parts.push(String(block.text ?? ""));
      else if (block.type === "image" && typeof block.data === "string") {
        // One that the model's provider refuses would be sent again with every later request, and refused each time.
        const bytes = Buffer.from(block.data, "base64");
        const mime = imageMime(bytes);
        if (mime && bytes.length <= MAX_IMAGE_BYTES) images.push({ mime, data: block.data });
        else parts.push(mime ? `[a picture of ${Math.round(bytes.length / 1024)} KB, too large to look at]` : `[a picture (${String(block.mimeType ?? "of no known kind")}) that the model cannot look at]`);
      }
      else if (block.type === "resource_link") parts.push(`[resource: ${String(block.uri ?? "")}${block.name ? ` (${String(block.name)})` : ""}]`);
      else if (block.type === "resource") {
        const resource = (block.resource ?? {}) as Json;
        parts.push(typeof resource.text === "string" ? resource.text : `[resource: ${String(resource.uri ?? "")}]`);
      } else parts.push(`[${String(block.type)} content, which keyser cannot show]`);
    }
    if (!parts.some((p) => p.trim()) && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent, null, 2));
    return { text: parts.join("\n").trim(), images, isError: result.isError === true };
  }

  close(): void {
    this.fail("closed");
    this.transport?.close();
  }
}
