// `keyser update`: replaces this program with the newest release, checked against the release's checksums. Also the
// command the desktop app and its installer use to put `keyser` where a terminal finds it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import type { CommandState } from "@agent-harness/protocol/messages.ts";
import { UsageError } from "../io/usage.ts";
import { PROGRAM, commandDir, inPathList, isProgram, putProgram, sweep, userPath, versionOf, type UserPath } from "../update/place.ts";
import { fetchReleaseFile, later, releasePage, updateState } from "../update/release.ts";

type Env = Record<string, string | undefined>;
const WINDOWS = process.platform === "win32";
const say = (line: string) => process.stdout.write(line + "\n");

/** The release file that holds the program for this system, named as the installers name it. */
export function archiveName(platform = process.platform, arch = process.arch, musl = isMusl()): string {
  if (platform === "win32") return "keyser-windows-x64.zip";
  const os = platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : undefined;
  const cpu = arch === "x64" ? "x64" : arch === "arm64" ? "arm64" : undefined;
  if (!os || !cpu) throw new Error(`There is no keyser program for ${platform} on ${arch}.`);
  return `keyser-${os}-${cpu}${os === "linux" && musl ? "-musl" : ""}.tar.gz`;
}

function isMusl(): boolean {
  if (process.platform !== "linux") return false;
  if (existsSync("/etc/alpine-release")) return true;
  const ldd = spawnSync("ldd", ["--version"], { encoding: "utf8" });
  return /musl/i.test(`${ldd.stdout ?? ""}${ldd.stderr ?? ""}`);
}

export async function update(argv: string[], current: string, env: Env = process.env): Promise<number> {
  const unknown = argv.find((arg) => arg !== "--check");
  if (unknown) throw new UsageError(`keyser update takes only --check, not "${unknown}".`);
  sweep(resolve(process.execPath, ".."));
  const state = await updateState(current, { fresh: true, env });
  if (!state.newer || !state.latest) {
    say(`Keyser ${current} is the newest version.`);
    return 0;
  }
  if (argv.includes("--check")) {
    say(`Keyser ${state.latest} is out (you have ${current}). Update with: keyser update`);
    say(`What is new: ${releasePage(state.latest)}`);
    return 0;
  }
  if (!isProgram()) {
    say(`Keyser ${state.latest} is out (you have ${current}). This keyser runs from its source folder, so update it there with git pull.`);
    return 1;
  }
  const name = archiveName();
  say(`Downloading Keyser ${state.latest}…`);
  const tmp = mkdtempSync(join(tmpdir(), "keyser-update-"));
  try {
    writeFileSync(join(tmp, name), await fetchReleaseFile(state.latest, name, env));
    // Windows has had a tar that opens zip files since 2018.
    const unpacked = spawnSync("tar", ["-xf", name], { cwd: tmp, encoding: "utf8", windowsHide: true });
    if (unpacked.status !== 0 || !existsSync(join(tmp, PROGRAM))) throw new Error(`The download could not be unpacked${unpacked.stderr ? `: ${unpacked.stderr.trim()}` : "."} Nothing was changed.`);
    putProgram(readFileSync(join(tmp, PROGRAM)), process.execPath);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  say(`Keyser is now ${versionOf(process.execPath) ?? state.latest}. What is new: ${releasePage(state.latest)}`);
  return 0;
}

interface Marker { path: string; created: boolean; addedPath: boolean }
const markerFile = (env: Env) => join(homeDir(env), "app-command.json");
const readMarker = (env: Env): Marker | undefined => {
  try {
    return JSON.parse(readFileSync(markerFile(env), "utf8")) as Marker;
  } catch {
    return undefined;
  }
};

/** Where the `keyser` command is and whether a terminal finds it. */
export function commandState(env: Env = process.env, path: UserPath = userPath): CommandState {
  const dir = commandDir(env);
  const program = join(dir, PROGRAM);
  const installed = existsSync(program);
  const onPath = inPathList(env.PATH ?? env.Path, dir) || (WINDOWS && path.has(dir));
  return {
    path: program,
    installed,
    ...(installed ? { version: versionOf(program) } : {}),
    onPath,
    ...(onPath || WINDOWS ? {} : { hint: `export PATH="${dir}:$PATH"` }),
  };
}

/**
 * Puts this program where a terminal finds it, for the desktop app, which carries the program inside it. A `keyser`
 * that is already there and is the same version or newer is left alone. What was added is written down, so that
 * taking it away later removes only that.
 */
export function installCommand(current: string, env: Env = process.env, path: UserPath = userPath): CommandState {
  if (!isProgram()) throw new Error("Only the keyser program can install itself, not keyser run from its source folder.");
  const dir = commandDir(env);
  const program = join(dir, PROGRAM);
  const marker = readMarker(env) ?? { path: program, created: false, addedPath: false };
  if (resolve(program) !== resolve(process.execPath)) {
    const existed = existsSync(program);
    const theirs = existed ? versionOf(program) : undefined;
    // One that is there but does not say its version is somebody else's business, and is not touched.
    if (!existed || (theirs && later(current, theirs))) {
      putProgram(process.execPath, program);
      marker.created ||= !existed;
    }
  }
  if (WINDOWS && env.KEYSER_NO_PATH !== "1" && !path.has(dir) && path.add(dir)) marker.addedPath = true;
  marker.path = program;
  mkdirSync(homeDir(env), { recursive: true, mode: 0o700 });
  writeFileSync(markerFile(env), JSON.stringify(marker) + "\n");
  return commandState(env, path);
}

/** Takes away what `installCommand` added, and nothing that was there before it or came another way. */
export function removeCommand(env: Env = process.env, path: UserPath = userPath): CommandState {
  const marker = readMarker(env);
  const dir = commandDir(env);
  if (marker?.created && resolve(marker.path) === resolve(join(dir, PROGRAM))) rmSync(marker.path, { force: true });
  if (marker?.created || marker?.addedPath) sweep(dir);
  const empty = !existsSync(dir) || readdirSync(dir).length === 0;
  if (WINDOWS && marker?.addedPath && empty) path.remove(dir);
  if (WINDOWS && marker?.created && empty) try { rmdirSync(dir); } catch { /* not ours to force */ }
  rmSync(markerFile(env), { force: true });
  return commandState(env, path);
}

/** `keyser app-command install|remove|status`: run by the desktop app and its installer. Not in the help: nobody types it. */
export function appCommand(argv: string[], current: string): number {
  const state = argv[0] === "install" ? installCommand(current) : argv[0] === "remove" ? removeCommand() : argv[0] === "status" ? commandState() : undefined;
  if (!state) throw new UsageError("keyser app-command takes install, remove or status.");
  say(JSON.stringify(state));
  return 0;
}
