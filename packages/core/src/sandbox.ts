// The sandbox. Commands run inside an operating-system sandbox where one exists: writes stay in the working
// directory and temp, and the network is closed unless allowed. File tools enforce the same write rule in-process,
// so it holds on every platform even without an OS backend.
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export type SandboxMode = "auto" | "on" | "off";
export type Backend = "bwrap" | "seatbelt" | "none";

export interface Sandbox {
  /** False only when the user turned the sandbox off. */
  enabled: boolean;
  /** What wraps commands. "none" means only the file tools' own write rule applies. */
  backend: Backend;
  allowNet: boolean;
  /** Real paths that may be written. */
  writable: string[];
  /**
   * When set, commands have no network of their own and can reach only this proxy, which decides what gets out.
   * `socket` is the proxy outside; `helper` is the program run inside the sandbox to carry connections to it from
   * `port` on the loopback. On macOS, where there is no separate network, `port` is the proxy's own.
   */
  via?: { socket: string; port: number; helper: string[] };
}

/** The environment that sends a command's connections to the sandbox's proxy. */
export function proxyEnv(port: number): Record<string, string> {
  const url = `http://127.0.0.1:${port}`;
  return { HTTP_PROXY: url, HTTPS_PROXY: url, ALL_PROXY: url, http_proxy: url, https_proxy: url, all_proxy: url, NO_PROXY: "", no_proxy: "" };
}

export const NO_SANDBOX: Sandbox = { enabled: false, backend: "none", allowNet: true, writable: [] };

/** Resolves symlinks through the nearest existing ancestor, so a link cannot smuggle a write outside. */
export function realTarget(path: string): string {
  let existing = resolve(path);
  const rest: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    rest.unshift(existing.slice(parent.length).replace(/^[\\/]/, ""));
    existing = parent;
  }
  return resolve(realpathSync(existing), ...rest);
}

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
};

export function canWrite(sandbox: Sandbox, path: string): boolean {
  if (!sandbox.enabled) return true;
  const target = realTarget(path);
  return sandbox.writable.some((root) => inside(root, target));
}

function works(command: string, args: string[]): boolean {
  try {
    return spawnSync(command, args, { stdio: "ignore", timeout: 10_000 }).status === 0;
  } catch {
    return false;
  }
}

/** Probes by running a real command, because bwrap can be installed yet blocked, as it is inside most containers. */
export function detectBackend(platform: string = process.platform): Backend {
  if (platform === "linux" && works("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "true"])) return "bwrap";
  if (platform === "darwin" && works("sandbox-exec", ["-p", "(version 1)(allow default)", "true"])) return "seatbelt";
  return "none";
}

export interface SandboxOptions {
  mode: SandboxMode;
  cwd: string;
  allowNet?: boolean;
  /** Extra directories that may be written, such as the trace directory. */
  extraWritable?: string[];
  backend?: Backend;
}

export function createSandbox(opts: SandboxOptions): Sandbox {
  if (opts.mode === "off") return NO_SANDBOX;
  const backend = opts.backend ?? detectBackend();
  if (opts.mode === "on" && backend === "none") {
    throw new Error("--sandbox on needs bubblewrap (bwrap) on Linux or sandbox-exec on macOS, and neither works here. Install bubblewrap, or use --sandbox auto. Windows has no command sandbox yet.");
  }
  // On Windows "/tmp" would mean a folder on the current drive, not the temp directory.
  const temp = process.platform === "win32" ? [tmpdir()] : [tmpdir(), "/tmp", "/var/tmp"];
  const roots = [opts.cwd, ...temp, ...(opts.extraWritable ?? [])].filter((p) => existsSync(p)).map((p) => realpathSync(p));
  return { enabled: true, backend, allowNet: opts.allowNet ?? false, writable: [...new Set(roots)] };
}

const seatbeltString = (s: string) => `"${s.replace(/[\\"]/g, "\\$&")}"`;

/** The argv that runs a bash command under the sandbox. */
export function wrapCommand(sandbox: Sandbox, command: string): string[] {
  let plain = ["bash", "-c", command];
  if (!sandbox.enabled) return plain;
  const via = sandbox.via;
  const env = via ? Object.entries(proxyEnv(via.port)) : [];
  if (via && sandbox.backend === "bwrap") {
    // Start the helper, wait until its port answers, run the command, then stop the helper and keep the command's exit code.
    const quoted = via.helper.map((part) => `'${part.replaceAll("'", `'\\''`)}'`).join(" ");
    const script = `${quoted} & helper=$!; for i in $(seq 1 100); do (exec 3<>/dev/tcp/127.0.0.1/${via.port}) 2>/dev/null && break; sleep 0.03; done; bash -c "$1"; code=$?; kill $helper 2>/dev/null; exit $code`;
    plain = ["bash", "-c", script, "bash", command];
  }
  if (sandbox.backend === "bwrap") {
    return [
      "bwrap",
      // Everything is readable, nothing is writable, then the allowed roots are bound back read-write.
      "--ro-bind", "/", "/",
      "--dev", "/dev",
      "--proc", "/proc",
      ...sandbox.writable.flatMap((root) => ["--bind", root, root]),
      ...(sandbox.allowNet && !via ? [] : ["--unshare-net"]),
      ...env.flatMap(([name, value]) => ["--setenv", name, value]),
      "--die-with-parent",
      "--",
      ...plain,
    ];
  }
  if (sandbox.backend === "seatbelt") {
    const profile = [
      "(version 1)",
      "(allow default)",
      "(deny file-write*)",
      `(allow file-write* ${sandbox.writable.map((root) => `(subpath ${seatbeltString(root)})`).join(" ")} (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/ttys[0-9]+$"))`,
      // With a proxy, the only connection allowed out is the one to it.
      ...(via ? ["(deny network*)", `(allow network-outbound (remote ip "localhost:${via.port}"))`] : sandbox.allowNet ? [] : ["(deny network*)"]),
    ].join("\n");
    return ["sandbox-exec", "-p", profile, ...(via ? ["env", ...env.map(([name, value]) => `${name}=${value}`)] : []), ...plain];
  }
  return plain;
}

/** One line for the system prompt, so the model knows the rules instead of discovering them by failing. */
export function describeSandbox(sandbox: Sandbox): string {
  if (!sandbox.enabled) return "";
  const net = sandbox.backend === "none" ? "" : sandbox.via ? " Commands reach the network only through the proxy in HTTP_PROXY and HTTPS_PROXY." : sandbox.allowNet ? "" : " Commands have no network access.";
  return `Sandbox: files can only be written inside the working directory and the temp directory.${net} If the task truly needs more, say so in your final reply instead of working around it.`;
}
