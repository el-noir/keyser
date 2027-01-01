import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Profile } from "../src/model/profile.ts";
import type { ModelRequest, ModelResponse, Provider, StopReason, ToolCall } from "../src/types.ts";

export const tmp = (name = "keyser-test-") => mkdtempSync(join(tmpdir(), name));

/** Removes a test's folder. On Windows a folder stays locked for a moment after the programs working in it are stopped, so this waits. */
export function removeDir(dir: string): void {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      Bun.sleepSync(100);
    }
  }
}

export const profile = (over: Partial<Profile> = {}): Profile => ({
  id: "test",
  match: ["*"],
  wire: "openai",
  maxOutputTokens: 1000,
  tools: ["read", "write", "edit", "search", "bash"],
  toolOutputCap: 4000,
  bashTimeoutSec: 10,
  bashMaxTimeoutSec: 20,
  ...over,
});

export interface Step {
  text?: string;
  calls?: Omit<ToolCall, "id">[];
  stop?: StopReason;
}

/** A provider that replays a script and records every request it was sent. */
export class ScriptedProvider implements Provider {
  requests: ModelRequest[] = [];
  private n = 0;
  constructor(private steps: Step[], private hook?: (turn: number) => void) {}

  async complete(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(structuredClone(req));
    const step = this.steps[this.n++];
    if (!step) throw new Error("script ran out");
    this.hook?.(this.n);
    const toolCalls = (step.calls ?? []).map((c, i) => ({ ...c, id: `c${this.n}_${i}` }));
    return {
      message: { role: "assistant", text: step.text ?? "", toolCalls },
      stop: step.stop ?? (toolCalls.length ? "tool_use" : "end"),
      usage: { input: 100, output: 10, cacheRead: 50, cacheWrite: 5 },
      model: "scripted",
    };
  }
}

/** Serves each queued response body once, as an SSE stream, and records request bodies. Questions about the server itself go unanswered. */
export function sseServer(responses: (string[] | { status: number; body: string; headers?: Record<string, string> })[]) {
  const bodies: Record<string, unknown>[] = [];
  const headers: Headers[] = [];
  const paths: string[] = [];
  let n = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      if (req.method === "GET") return new Response("Not found", { status: 404 });
      bodies.push((await req.json()) as Record<string, unknown>);
      headers.push(req.headers);
      paths.push(new URL(req.url).pathname + new URL(req.url).search);
      const r = responses[n++];
      if (!r) return new Response("no more responses", { status: 500 });
      if (!Array.isArray(r)) return new Response(r.body, { status: r.status, headers: r.headers });
      return new Response(r.join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, bodies, headers, paths, stop: () => server.stop(true) };
}

export const data = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;
export const event = (type: string, obj: Record<string, unknown>) => `event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`;

/** How tests start the CLI: the bash launcher, or Bun directly on Windows, where a script cannot be spawned as a program. */
export const ahArgv = (bin: string): string[] => (process.platform === "win32" ? [process.execPath, join(bin, "..", "src", "main.ts")] : [join(bin, "keyser")]);

/** Where tests keep the Windows sandbox helper: one temp folder for the whole run, so it is built once and the real profile is left alone. */
export const SANDBOX_DIR = join(tmpdir(), "keyser-test-sandbox");

/** The environment for a child `keyser`: only PATH and a home folder, plus what Windows needs to start any program. */
export function childEnv(home: string, extra: Record<string, string> = {}): Record<string, string> {
  const keep = ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "windir", "ComSpec", "PATHEXT", "TEMP", "TMP", "ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"];
  // Windows reads names without regard to case, so a name given in `extra` must not also arrive in another spelling.
  const given = new Set(Object.keys(extra).map((k) => k.toLowerCase()));
  const seen = new Set<string>();
  const base = Object.fromEntries(keep.filter((k) => process.env[k] !== undefined && !given.has(k.toLowerCase()) && !seen.has(k.toLowerCase()) && seen.add(k.toLowerCase())).map((k) => [k, process.env[k]!]));
  return { ...base, HOME: home, USERPROFILE: home, KEYSER_SANDBOX_DIR: SANDBOX_DIR, ...extra };
}
