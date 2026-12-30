// The sandbox. Commands run inside an operating-system sandbox where one exists: writes stay in the working
// directory and temp, and the network is closed unless allowed. File tools enforce the same write rule in-process,
// so it holds on every platform even without an OS backend.
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homeDir } from "./providers/registry.ts";
import { grantWindows, prepareWindowsSandbox, windowsArgv, type WindowsSandbox } from "./sandbox-windows.ts";
import { defaultShell, shellArgv, usePowerShell, type Shell } from "./shell.ts";

export type SandboxMode = "auto" | "on" | "off";
/** "restricted" is Windows: a write-restricted token, which holds writes and cannot close the network. */
export type Backend = "bwrap" | "seatbelt" | "restricted" | "none";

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
  /** Set with the "restricted" backend. */
  windows?: WindowsSandbox;
  /** Why no command sandbox could be set up, where one was expected. */
  why?: string;
}

/** Whether the sandbox can keep commands off the network. On Windows it cannot: there commands are only pointed away from it. */
export const holdsNetwork = (sandbox: Sandbox) => sandbox.enabled && (sandbox.backend === "bwrap" || sandbox.backend === "seatbelt");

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
  if (platform === "win32" && process.platform === "win32" && process.env.KEYSER_WINDOWS_SANDBOX !== "off") return "restricted";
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
  let backend = opts.backend ?? detectBackend();
  let windows: WindowsSandbox | undefined;
  const why: { reason?: string } = {};
  // Git Bash cannot start with a restricted token: its runtime shares memory between its programs in a way the
  // token forbids. So the sandbox means PowerShell. Bash is what models write best, so that trade is the user's to
  // make: with "auto" a Git Bash user keeps bash and no sandbox, and "on" switches commands to PowerShell.
  if (backend === "restricted" && !opts.backend && defaultShell().kind === "bash") {
    if (opts.mode === "on") usePowerShell();
    else {
      backend = "none";
      why.reason = "Git Bash cannot run inside the Windows sandbox. To run commands in PowerShell inside it instead: keyser config set sandbox on";
    }
  }
  if (backend === "restricted") {
    // Built and tried for real with the shell commands will use: a sandbox that cannot run them is no sandbox.
    // The helper is the same for every settings folder, so it is kept once per user and not rebuilt for each.
    const local = process.env.LOCALAPPDATA;
    windows = prepareWindowsSandbox(process.env.KEYSER_SANDBOX_DIR ?? (local ? join(local, "keyser", "sandbox") : join(homeDir(), "sandbox")), process.env, why);
    const folders = [opts.cwd, ...(opts.extraWritable ?? [])].filter((p) => existsSync(p));
    const refused = windows && grantWindows(windows, [windows.temp, ...folders]);
    if (refused) {
      why.reason = `this folder's permissions could not be changed to let sandboxed commands write in it (${refused})`;
      windows = undefined;
    }
    if (windows && !opts.backend) {
      const probe = windowsArgv(windows, shellArgv(defaultShell(), "echo sandbox-ok"), true);
      const tried = spawnSync(probe[0]!, probe.slice(1), { cwd: opts.cwd, encoding: "utf8", timeout: 30_000, windowsHide: true });
      if (tried.status !== 0 || !tried.stdout.includes("sandbox-ok")) {
        why.reason = `a test command did not run in it (${(tried.stderr || String(tried.error ?? `exit code ${tried.status}`)).trim().split("\n")[0]})`;
        windows = undefined;
      }
    }
    if (!windows) backend = "none";
  }
  if (opts.mode === "on" && backend === "none") {
    throw new Error(`--sandbox on needs a command sandbox, and none works here${why.reason ? `: ${why.reason}` : ""}. It takes bubblewrap (bwrap) on Linux, sandbox-exec on macOS, or the .NET Framework compiler that ships with Windows. Use --sandbox auto to carry on without one.`);
  }
  // On Windows "/tmp" would mean a folder on the current drive, not the temp directory.
  const temp = process.platform === "win32" ? [tmpdir()] : [tmpdir(), "/tmp", "/var/tmp"];
  const roots = [opts.cwd, ...temp, ...(opts.extraWritable ?? [])].filter((p) => existsSync(p)).map((p) => realpathSync(p));
  return { enabled: true, backend, allowNet: opts.allowNet ?? false, writable: [...new Set(roots)], ...(windows ? { windows } : {}), ...(why.reason ? { why: why.reason } : {}) };
}

const seatbeltString = (s: string) => `"${s.replace(/[\\"]/g, "\\$&")}"`;

/** The argv that runs a command under the sandbox. `shell` matters on Windows only, where bash is not a given. */
export function wrapCommand(sandbox: Sandbox, command: string, shell?: Shell): string[] {
  if (sandbox.enabled && sandbox.backend === "restricted" && sandbox.windows) return windowsArgv(sandbox.windows, shellArgv(shell ?? defaultShell(), command), sandbox.allowNet);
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
  if (sandbox.backend === "restricted") return `Sandbox: commands can write only inside the working directory and the temp directory in TEMP; a write anywhere else is refused as "access denied".${sandbox.allowNet ? "" : " Commands should not use the network."} If the task truly needs more, say so in your final reply instead of working around it.`;
  const net = sandbox.backend === "none" ? "" : sandbox.via ? " Commands reach the network only through the proxy in HTTP_PROXY and HTTPS_PROXY." : sandbox.allowNet ? "" : " Commands have no network access.";
  return `Sandbox: files can only be written inside the working directory and the temp directory.${net} If the task truly needs more, say so in your final reply instead of working around it.`;
}
