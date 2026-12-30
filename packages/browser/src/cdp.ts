// Drives the Chrome or Edge already installed on the machine, through the browser's own DevTools protocol.
// Nothing is downloaded and no automation library is involved: the browser is started with a debugging port on
// this machine only, and commands go to it over a WebSocket.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";

type Env = Record<string, string | undefined>;

/** Where Chrome, Edge or Chromium usually live. `KEYSER_BROWSER` names one outright. */
export function browserCandidates(platform: string = process.platform, env: Env = process.env): string[] {
  const named = env.KEYSER_BROWSER?.trim() ? [env.KEYSER_BROWSER.trim()] : [];
  if (platform === "win32") {
    const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter((r): r is string => Boolean(r));
    const apps = [["Google", "Chrome", "Application", "chrome.exe"], ["Microsoft", "Edge", "Application", "msedge.exe"], ["Chromium", "Application", "chrome.exe"], ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"]];
    return [...named, ...apps.flatMap((app) => roots.map((root) => win32.join(root, ...app)))];
  }
  if (platform === "darwin") {
    return [...named, ...["Google Chrome", "Microsoft Edge", "Chromium", "Brave Browser"].map((app) => `/Applications/${app}.app/Contents/MacOS/${app}`)];
  }
  const names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "microsoft-edge-stable", "brave-browser"];
  const dirs = (env.PATH ?? "").split(":").filter(Boolean);
  return [...named, ...names.flatMap((name) => dirs.map((dir) => posix.join(dir, name))), "/opt/pw-browsers/chromium"];
}

export function findBrowser(platform: string = process.platform, env: Env = process.env, exists: (path: string) => boolean = existsSync): string | undefined {
  return browserCandidates(platform, env).find(exists);
}

export class CdpError extends Error {}

interface Pending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** One connection to the browser. Commands are sent to a page by its session id. */
export class Cdp {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Set<(method: string, params: Record<string, unknown>, sessionId?: string) => void>();
  private closed: string | undefined;

  private constructor(private socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: { message?: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
      if (message.id !== undefined) {
        const waiting = this.pending.get(message.id);
        if (!waiting) return;
        this.pending.delete(message.id);
        clearTimeout(waiting.timer);
        if (message.error) waiting.reject(new CdpError(message.error.message ?? "the browser refused the command"));
        else waiting.resolve(message.result ?? {});
      } else if (message.method) {
        for (const listener of this.listeners) listener(message.method, message.params ?? {}, message.sessionId);
      }
    });
    const lost = (why: string) => {
      this.closed = why;
      for (const waiting of this.pending.values()) {
        clearTimeout(waiting.timer);
        waiting.reject(new CdpError(why));
      }
      this.pending.clear();
    };
    socket.addEventListener("close", () => lost("The browser closed."));
    socket.addEventListener("error", () => lost("The connection to the browser failed."));
  }

  static connect(url: string, timeoutMs = 10_000): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      const timer = setTimeout(() => reject(new CdpError("The browser did not accept a connection in time.")), timeoutMs);
      socket.addEventListener("open", () => { clearTimeout(timer); resolve(new Cdp(socket)); });
      socket.addEventListener("error", () => { clearTimeout(timer); reject(new CdpError("Could not connect to the browser.")); });
    });
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 30_000): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new CdpError(this.closed));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new CdpError(`The browser did not answer ${method} within ${timeoutMs / 1000} seconds.`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  on(listener: (method: string, params: Record<string, unknown>, sessionId?: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Resolves with the first event of this name, or rejects after the timeout. */
  once(method: string, sessionId: string | undefined, timeoutMs: number): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const off = this.on((name, params, from) => {
        if (name !== method || (sessionId && from !== sessionId)) return;
        clearTimeout(timer);
        off();
        resolve(params);
      });
      const timer = setTimeout(() => { off(); reject(new CdpError(`Timed out waiting for ${method}.`)); }, timeoutMs);
    });
  }

  close(): void {
    this.closed ??= "The browser was closed.";
    this.socket.close();
  }
}

export interface RunningBrowser {
  cdp: Cdp;
  path: string;
  /** Stops the browser and removes its temporary profile. */
  close: () => Promise<void>;
  /** Stops the browser at once, without waiting. For when the process itself is ending. */
  kill: () => void;
}

export interface LaunchOptions {
  path?: string;
  headless?: boolean;
  timeoutMs?: number;
  /** When set, every page load goes through this proxy, this machine's own addresses included. */
  proxy?: string;
}

/**
 * Starts the browser with a fresh, empty profile, so the agent never sees the user's own logins, history or tabs.
 * The debugging port is chosen by the browser and listens on this machine only.
 */
export async function launchBrowser(opts: LaunchOptions = {}): Promise<RunningBrowser> {
  const path = opts.path ?? findBrowser();
  if (!path) throw new CdpError("No Chrome, Edge or Chromium was found on this machine. Install one, or set KEYSER_BROWSER to its full path.");
  const profile = mkdtempSync(join(tmpdir(), "keyser-browser-"));
  const args = [
    "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    "--disable-background-networking", "--disable-sync", "--disable-component-update", "--mute-audio", "--window-size=1280,800",
    ...(opts.headless === false ? [] : ["--headless=new", "--disable-gpu"]),
    // Chrome refuses to start its own sandbox as root, which is how containers and CI run.
    ...(process.platform === "linux" && (process.getuid?.() === 0 || process.env.CI) ? ["--no-sandbox"] : []),
    ...(opts.proxy ? [`--proxy-server=${opts.proxy}`, "--proxy-bypass-list=<-loopback>", "--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"] : []),
    "about:blank",
  ];
  const child: ChildProcess = spawn(path, args, { stdio: "ignore", windowsHide: true, detached: process.platform !== "win32" });
  let exited: number | null | undefined;
  child.on("exit", (code) => { exited = code; });
  child.on("error", () => { exited = -1; });

  const kill = () => {
    if (exited !== undefined || !child.pid) return;
    try {
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      else process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // Still held for a moment on Windows; the system's temporary folder is cleaned in time.
    }
  };
  const close = async () => {
    if (exited === undefined && child.pid) {
      kill();
      await new Promise((r) => setTimeout(r, 200));
    }
    // The browser may still hold files in its profile for a moment on Windows.
    for (let i = 0; i < 5; i++) {
      try {
        rmSync(profile, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
  };

  // The browser writes the port it chose, and the path of its control endpoint, into its profile folder.
  const portFile = join(profile, "DevToolsActivePort");
  const deadline = Date.now() + (opts.timeoutMs ?? 30_000);
  try {
    for (;;) {
      if (exited !== undefined) throw new CdpError(`The browser at ${path} stopped as soon as it started (exit code ${exited}).`);
      if (existsSync(portFile)) {
        const [port, endpoint] = readFileSync(portFile, "utf8").trim().split("\n");
        if (port && endpoint) {
          const cdp = await Cdp.connect(`ws://127.0.0.1:${port.trim()}${endpoint.trim()}`);
          return { cdp, path, close: async () => { cdp.close(); await close(); }, kill };
        }
      }
      if (Date.now() > deadline) throw new CdpError(`The browser at ${path} did not open its control port in time.`);
      await new Promise((r) => setTimeout(r, 100));
    }
  } catch (err) {
    await close();
    throw err;
  }
}
