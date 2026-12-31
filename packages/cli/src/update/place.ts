// Putting the keyser program where a terminal finds it: the same folder the release installers use, so there is only
// ever one `keyser` command however it arrived.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";

type Env = Record<string, string | undefined>;
const WINDOWS = process.platform === "win32";
export const PROGRAM = WINDOWS ? "keyser.exe" : "keyser";

/** True when this is the one-file program, not the source run by bun. Only the program can copy or replace itself. */
export const isProgram = () => !/^bun(\.exe)?$/i.test(basename(process.execPath));

/** The folder install.sh and install.ps1 use. */
export const commandDir = (env: Env = process.env) =>
  env.KEYSER_INSTALL_DIR ?? (WINDOWS ? join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Programs", "keyser") : join(env.HOME ?? homedir(), ".local", "bin"));

/** The version a keyser program reports, or undefined when it does not run. */
export function versionOf(program: string): string | undefined {
  try {
    const out = spawnSync(program, ["--version"], { encoding: "utf8", timeout: 20_000, windowsHide: true });
    return /keyser (\d+\.\d+\.\d+\S*)/.exec(out.stdout ?? "")?.[1];
  } catch {
    return undefined;
  }
}

/** Puts a program in place in one step. A running program cannot be overwritten on Windows, but it can be renamed out of the way. */
export function putProgram(from: string | Buffer, target: string): void {
  const dir = resolve(target, "..");
  mkdirSync(dir, { recursive: true });
  const fresh = join(dir, `.keyser.new-${process.pid}${WINDOWS ? ".exe" : ""}`);
  if (typeof from === "string") copyFileSync(from, fresh);
  else writeFileSync(fresh, from);
  chmodSync(fresh, 0o755);
  if (WINDOWS && existsSync(target)) renameSync(target, join(dir, `keyser.old-${Date.now()}.exe`));
  renameSync(fresh, target);
  sweep(dir);
}

/** Removes programs that were renamed out of the way earlier. One that is still running stays until next time. */
export function sweep(dir: string): void {
  try {
    for (const name of readdirSync(dir)) if (/^keyser\.old-.*\.exe$/.test(name)) rmSync(join(dir, name), { force: true });
  } catch {
    // Still in use, or the folder is gone.
  }
}

const same = (a: string, b: string) => (WINDOWS ? a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase() : a.replace(/\/+$/, "") === b.replace(/\/+$/, ""));
export const inPathList = (list: string | undefined, dir: string, separator = delimiter) => (list ?? "").split(separator).some((part) => part && same(part, dir));

const powershell = (script: string, dir: string) =>
  spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", timeout: 30_000, windowsHide: true, env: { ...process.env, KEYSER_PATH_DIR: dir } });

/** The person's own PATH on Windows, which is where install.ps1 adds the folder. A terminal opened later sees it. */
export const userPath = {
  has: (dir: string): boolean => inPathList(powershell('[Environment]::GetEnvironmentVariable("Path", "User")', dir).stdout?.trim(), dir, ";"),
  add: (dir: string): boolean =>
    powershell('$p = [Environment]::GetEnvironmentVariable("Path", "User"); $j = if ($p) { $p.TrimEnd(";") + ";" + $env:KEYSER_PATH_DIR } else { $env:KEYSER_PATH_DIR }; [Environment]::SetEnvironmentVariable("Path", $j, "User")', dir).status === 0,
  remove: (dir: string): boolean =>
    powershell('$d = $env:KEYSER_PATH_DIR.TrimEnd("\\"); $p = [Environment]::GetEnvironmentVariable("Path", "User"); $k = ($p -split ";" | Where-Object { $_ -and ($_.TrimEnd("\\") -ine $d) }) -join ";"; [Environment]::SetEnvironmentVariable("Path", $k, "User")', dir).status === 0,
};
export type UserPath = typeof userPath;
