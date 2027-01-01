// What the newest release is, and getting one of its files with its checksum checked. Used by `keyser update`, by the
// one-line note in the terminal, and by the desktop app.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import type { UpdateState } from "@agent-harness/protocol/messages.ts";
import { loadSettings } from "../config/settings.ts";

type Env = Record<string, string | undefined>;
const REPO = "el-noir/keyser";
const DAY_MS = 24 * 60 * 60 * 1000;

/** Where the newest release is asked about, and where a release's files are. Both can be pointed elsewhere, as the installers allow. */
const latestUrl = (env: Env) => env.KEYSER_UPDATE_URL ?? `https://api.github.com/repos/${REPO}/releases/latest`;
export const filesUrl = (version: string, env: Env = process.env) => env.KEYSER_RELEASE_URL ?? `https://github.com/${REPO}/releases/download/v${version}`;
export const releasePage = (version: string) => `https://github.com/${REPO}/releases/tag/v${version}`;

const numbers = (version: string) => version.replace(/^v/, "").split(/[.+-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
/** True when `a` is a later version than `b`. */
export function later(a: string, b: string): boolean {
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** Why nothing may be asked on its own: private mode sends nothing out, and a script or a person who said no gets no notes. */
export function checksOff(env: Env = process.env, cwd = process.cwd()): string | undefined {
  if (env.KEYSER_NO_UPDATE_CHECK === "1") return "KEYSER_NO_UPDATE_CHECK is set";
  if (env.CI) return "this is a CI run";
  try {
    if (loadSettings(cwd, env).values.private === "on") return "private mode is on";
  } catch {
    // A broken settings file is reported where settings are used, not here.
  }
  return undefined;
}

/** Asks which version is the newest release. */
export async function latestVersion(env: Env = process.env): Promise<string> {
  const res = await fetch(latestUrl(env), { headers: { accept: "application/vnd.github+json", "user-agent": "keyser" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`The release list answered ${res.status}.`);
  const tag = ((await res.json()) as { tag_name?: unknown }).tag_name;
  if (typeof tag !== "string" || !/^v?\d+\.\d+\.\d+/.test(tag)) throw new Error("The release list named no version.");
  return tag.replace(/^v/, "");
}

const noteFile = (env: Env) => join(homeDir(env), "update.json");
interface Note { checked: number; latest?: string }
const readNote = (env: Env): Note => {
  try {
    const note = JSON.parse(readFileSync(noteFile(env), "utf8")) as Note;
    return typeof note.checked === "number" ? note : { checked: 0 };
  } catch {
    return { checked: 0 };
  }
};
const writeNote = (note: Note, env: Env) => {
  try {
    mkdirSync(homeDir(env), { recursive: true, mode: 0o700 });
    writeFileSync(noteFile(env), JSON.stringify(note) + "\n");
  } catch {
    // Not being able to remember only means asking again next time.
  }
};


/**
 * Whether a newer release is out. Asks at most once a day unless `fresh`, and never when checks are off; then it
 * answers from what it last learned, if anything.
 */
export async function updateState(current: string, { fresh = false, env = process.env as Env } = {}): Promise<UpdateState> {
  const off = fresh ? undefined : checksOff(env);
  let note = readNote(env);
  if (!off && (fresh || Date.now() - note.checked > DAY_MS)) {
    try {
      note = { checked: Date.now(), latest: await latestVersion(env) };
    } catch (e) {
      if (fresh) throw e;
      note = { ...note, checked: Date.now() };
    }
    writeNote(note, env);
  }
  return { current, latest: note.latest, newer: Boolean(note.latest && later(note.latest, current)), ...(off ? { off } : {}) };
}

/**
 * The line a terminal session shows when a newer release is already known, and a look for a newer one that nobody
 * waits for. Nothing is asked when checks are off.
 */
export function updateNotice(current: string, env: Env = process.env): string | undefined {
  if (checksOff(env)) return undefined;
  const note = readNote(env);
  if (Date.now() - note.checked > DAY_MS) void updateState(current, { env }).catch(() => {});
  return note.latest && later(note.latest, current) ? `Keyser ${note.latest} is out (you have ${current}). Update with: keyser update` : undefined;
}

/** Enough for a slow line, and an end for one that hangs. */
const DOWNLOAD_MS = 30 * 60_000;

/** Downloads one file of a release and checks it against the release's SHA256SUMS. Nothing is returned unless it matches. */
export async function fetchReleaseFile(version: string, name: string, env: Env = process.env): Promise<Buffer> {
  const base = filesUrl(version, env);
  const get = async (file: string) => {
    const res = await fetch(`${base}/${file}`, { headers: { "user-agent": "keyser" }, redirect: "follow", signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if (!res.ok) throw new Error(`Could not download ${file}: the server answered ${res.status}.`);
    return Buffer.from(await res.arrayBuffer());
  };
  const sums = (await get("SHA256SUMS")).toString("utf8");
  const want = sums.split("\n").map((line) => line.trim().split(/\s+/)).find((parts) => parts[1] === name)?.[0];
  if (!want) throw new Error(`The release has no checksum for ${name}.`);
  const data = await get(name);
  if (createHash("sha256").update(data).digest("hex") !== want.toLowerCase()) throw new Error(`The download of ${name} does not match its checksum. Nothing was changed.`);
  return data;
}
