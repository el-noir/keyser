// Getting a newer version of the app, and keeping the `keyser` command for terminals in step with it. Whether there is
// a newer version is asked by the keyser program, which knows when not to ask. The app is not signed, so nothing is
// swapped behind the person's back: Windows runs the new installer, Linux replaces its one file, and a Mac is handed
// the disk image to drag across.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, shell } from "electron";
import { program } from "./engine.ts";
import { environment } from "./environment.ts";
import * as store from "./store.ts";

const FILES: Partial<Record<NodeJS.Platform, string>> = {
  win32: "keyser-desktop-windows-x64.exe",
  darwin: "keyser-desktop-mac-arm64.dmg",
  linux: "keyser-desktop-linux-x86_64.AppImage",
};
const page = (version: string) => `https://github.com/el-noir/keyser/releases/tag/v${version}`;

/** The checksum a release lists for one of its files. */
export function listedSum(sums: string, name: string): string | undefined {
  return sums.split("\n").map((line) => line.trim().split(/\s+/)).find((parts) => parts[1] === name)?.[0]?.toLowerCase();
}

async function download(version: string, name: string): Promise<Buffer> {
  const base = process.env.KEYSER_RELEASE_URL ?? `https://github.com/el-noir/keyser/releases/download/v${version}`;
  const get = async (file: string) => {
    const res = await fetch(`${base}/${file}`);
    if (!res.ok) throw new Error(`Could not download ${file}: the server answered ${res.status}.`);
    return Buffer.from(await res.arrayBuffer());
  };
  const want = listedSum((await get("SHA256SUMS")).toString("utf8"), name);
  if (!want) throw new Error(`The release has no checksum for ${name}.`);
  const data = await get(name);
  if (createHash("sha256").update(data).digest("hex") !== want) throw new Error("The download does not match its checksum. Nothing was changed.");
  return data;
}

/**
 * Brings the app to `version`. Returns what the person should know, or nothing when the app is about to close and come
 * back by itself. `closing` is called just before it closes.
 */
export async function installUpdate(version: string, closing: () => void = () => {}): Promise<string> {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("That is not a version.");
  const name = FILES[process.platform];
  const appImage = process.env.APPIMAGE;
  const fits = process.platform === "win32" || (process.platform === "darwin" && process.arch === "arm64") || (process.platform === "linux" && process.arch === "x64" && Boolean(appImage));
  if (!app.isPackaged || !name || !fits) {
    await shell.openExternal(page(version));
    return `This copy of Keyser cannot replace itself, so the page for ${version} is open in your browser.`;
  }
  const data = await download(version, name);
  if (process.platform === "linux") {
    writeFileSync(`${appImage}.new`, data);
    chmodSync(`${appImage}.new`, 0o755);
    renameSync(`${appImage}.new`, appImage!);
    store.save({ command: "" });
    app.relaunch({ execPath: appImage!, args: process.argv.slice(1) });
    closing();
    setTimeout(() => app.quit(), 200);
    return "";
  }
  if (process.platform === "darwin") {
    const file = join(app.getPath("downloads"), name);
    writeFileSync(file, data);
    const failed = await shell.openPath(file);
    return failed ? `Keyser ${version} is in your Downloads folder as ${name}. Open it and drag Keyser onto Applications.` : `Keyser ${version} is open. Close this window, drag Keyser onto Applications to replace the old one, and open it again.`;
  }
  const dir = join(app.getPath("temp"), "keyser-desktop-update");
  mkdirSync(dir, { recursive: true });
  const installer = join(dir, name);
  writeFileSync(installer, data);
  // The installer closes this app, puts the new one and its `keyser` command in place, and opens it again.
  spawn(installer, [], { detached: true, stdio: "ignore" }).unref();
  closing();
  setTimeout(() => app.quit(), 500);
  return "";
}

/**
 * Puts the program the app carries where a terminal finds it, once for each version of the app. One download then
 * gives both. A `keyser` that is already there and as new is left alone, and so is a person's choice to remove it.
 */
export function syncCommand(): void {
  const version = app.getVersion();
  // Tests and a second copy have a data folder of their own, and must not reach into the real home folder.
  if (!app.isPackaged || process.env.KEYSER_APP_DATA || store.load().command === version || store.load().command === "off") return;
  const [command = "", ...first] = program();
  execFile(command, [...first, "app-command", "install"], { env: environment(), windowsHide: true }, (failed) => {
    if (!failed) store.save({ command: version });
  });
}
