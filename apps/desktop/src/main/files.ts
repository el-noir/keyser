// The project's files: listing, reading, saving, and noticing changes made elsewhere.
import { isUtf8 } from "node:buffer";
import { watch, type FSWatcher } from "node:fs";
import { access, mkdir, open, opendir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { LISTED, type Entry, type FileContent } from "@shared/api.ts";
import { git } from "./git.ts";
import { inside, named } from "./paths.ts";

const MAX_TEXT = 5 * 1024 * 1024;
const MAX_PICTURE = 20 * 1024 * 1024;
const MAX_NAMES = 20_000;
const PICTURES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon", ".bmp": "image/bmp", ".avif": "image/avif" };
/** Never shown in the tree. */
const HIDDEN = new Set([".git", ".DS_Store", "Thumbs.db"]);
/** Shown, but not searched for names when there is no git to ask. */
const HEAVY = new Set(["node_modules", "dist", "build", "out", "target", "vendor", "__pycache__", ".venv", "venv", ".next", ".cache"]);

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export async function list(root: string, folder: string): Promise<Entry[]> {
  const full = await inside(root, folder);
  let found = (await readdir(full, { withFileTypes: true })).filter((e) => !HIDDEN.has(e.name));
  // Putting hundreds of thousands of names in order as people do takes seconds, and every window waits for it.
  if (found.length > LISTED) found = found.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || (a.name < b.name ? -1 : 1)).slice(0, LISTED + 1);
  const entries = await Promise.all(found.map(async (e): Promise<Entry> => {
    const path = join(full, e.name);
    const isFolder = e.isSymbolicLink() ? await stat(path).then((s) => s.isDirectory(), () => false) : e.isDirectory();
    return { name: e.name, path: named(root, path), folder: isFolder };
  }));
  return entries.sort((a, b) => Number(b.folder) - Number(a.folder) || byName.compare(a.name, b.name));
}

export async function allFiles(root: string): Promise<string[]> {
  const known = await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  if (known.ok) return [...new Set(known.out.split("\0").filter(Boolean))].slice(0, MAX_NAMES);
  const names: string[] = [];
  const folders = [root];
  while (folders.length && names.length < MAX_NAMES) {
    const folder = folders.shift()!;
    try {
      // Read piece by piece: one folder alone can hold more than will ever be used.
      for await (const e of await opendir(folder, { bufferSize: 1000 })) {
        if (HIDDEN.has(e.name)) continue;
        if (e.isDirectory()) {
          if (!HEAVY.has(e.name)) folders.push(join(folder, e.name));
        } else if (e.isFile() && names.push(named(root, join(folder, e.name))) >= MAX_NAMES) break;
      }
    } catch {
      // A folder that may not be read, or is gone by now.
    }
  }
  return names;
}

export async function read(root: string, path: string): Promise<FileContent> {
  const full = await inside(root, path);
  const info = await stat(full);
  if (!info.isFile()) return { kind: "other", why: "This is not a file that can be opened." };
  const picture = PICTURES[extname(path).toLowerCase()];
  if (info.size > (picture ? MAX_PICTURE : MAX_TEXT)) return { kind: "other", why: `This file is ${Math.round(info.size / 1024 / 1024)} MB, too big to open here.` };
  const bytes = await readFile(full);
  if (picture) return { kind: "picture", url: `data:${picture};base64,${bytes.toString("base64")}` };
  if (bytes.subarray(0, 8000).includes(0)) return { kind: "other", why: "This is not a text file, so there is nothing to show." };
  return { kind: "text", text: bytes.toString("utf8"), stamp: info.mtimeMs };
}

export async function write(root: string, path: string, text: string, stamp?: number): Promise<number> {
  const full = await inside(root, path);
  if (stamp !== undefined) {
    const now = await stat(full).then((s) => s.mtimeMs, () => undefined);
    if (now !== undefined && now !== stamp) throw new Error(`${path} changed on disk since you opened it.`);
  }
  await replace(full, Buffer.from(text));
  return (await stat(full)).mtimeMs;
}

/** Writes over a file where it is. On a disk that is full, a plain write empties the file before it fails. This puts back what was there. */
async function replace(full: string, text: Buffer) {
  const before = await readFile(full).catch(() => undefined);
  if (!before) return writeFile(full, text);
  // It was shown with marks in place of the letters that could not be read, and those would be saved over the letters.
  if (!isUtf8(before)) throw new Error("This file keeps its letters in an older way (not UTF-8), and saving it here would damage them. Change it in the program it was made with.");
  const file = await open(full, "r+");
  const put = async (bytes: Buffer) => {
    for (let at = 0; at < bytes.length; ) at += (await file.write(bytes, at, bytes.length - at, at)).bytesWritten;
    await file.truncate(bytes.length);
  };
  try {
    await put(text).catch(async (e: unknown) => {
      await put(before);
      throw e;
    });
  } finally {
    await file.close();
  }
}

const exists = (path: string) => access(path).then(() => true, () => false);

export async function create(root: string, path: string, folder: boolean): Promise<void> {
  const full = await inside(root, path);
  if (await exists(full)) throw new Error(`${path} already exists.`);
  await mkdir(folder ? full : dirname(full), { recursive: true });
  if (!folder) await writeFile(full, "", { flag: "wx" });
}

export async function move(root: string, from: string, to: string): Promise<void> {
  const [a, b] = [await inside(root, from), await inside(root, to)];
  // Changing only capitals is the same file on Windows and Mac, and is allowed.
  if (a.toLowerCase() !== b.toLowerCase() && (await exists(b))) throw new Error(`${to} already exists.`);
  await mkdir(dirname(b), { recursive: true });
  await rename(a, b);
}

/** Watches only the folders on screen. Watching a whole project would mean every file in node_modules. */
export class Watcher {
  #open = new Map<string, FSWatcher>();
  #changed = new Set<string>();
  #timer: NodeJS.Timeout | undefined;

  constructor(private root: string, private tell: (folders: string[]) => void) {}

  async set(folders: string[]) {
    for (const [folder, w] of this.#open) {
      if (folders.includes(folder)) continue;
      w.close();
      this.#open.delete(folder);
    }
    for (const folder of folders) {
      if (this.#open.has(folder)) continue;
      try {
        const w = watch(await inside(this.root, folder), () => this.#note(folder));
        w.on("error", () => {
          w.close();
          this.#open.delete(folder);
          this.#note(folder);
        });
        this.#open.set(folder, w);
      } catch {
        // The folder is gone, or the system has no watches left. The tree still refreshes when the window is used.
      }
    }
  }

  #note(folder: string) {
    this.#changed.add(folder);
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      const folders = [...this.#changed];
      this.#changed.clear();
      this.tell(folders);
    }, 120);
  }

  close() {
    clearTimeout(this.#timer);
    for (const w of this.#open.values()) w.close();
    this.#open.clear();
  }
}
