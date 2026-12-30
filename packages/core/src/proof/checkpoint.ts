// Checkpoints. Before the write or edit tool changes a file, its original content is saved. Each batch of tool calls
// from one model turn is one checkpoint, and undo restores the newest one. Changes made by bash commands are not
// tracked: only the file tools know what they are about to touch.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, copyFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

interface Entry {
  path: string;
  /** False when the agent created the file, so undo deletes it. */
  existed: boolean;
  /** File name of the saved original inside the checkpoint folder. */
  blob?: string;
  mode?: number;
}

export interface Checkpoint {
  id: number;
  label: string;
  time: string;
  files: Entry[];
}

export interface UndoResult {
  checkpoint: Checkpoint;
  restored: string[];
  deleted: string[];
}

export class CheckpointStore {
  private current: Checkpoint | undefined;
  private nextId: number;

  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.nextId = this.ids().reduce((max, id) => Math.max(max, id), 0) + 1;
  }

  private ids(): number[] {
    return readdirSync(this.dir).map(Number).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  }

  private folder(id: number): string {
    return join(this.dir, String(id));
  }

  /** Starts a new batch. Nothing is written until a file is actually saved, so read-only turns leave no checkpoint. */
  begin(label: string): void {
    this.current = { id: 0, label, time: new Date().toISOString(), files: [] };
  }

  /** Saves a file's current state, once per batch, before it is changed. */
  save(path: string): void {
    const cp = (this.current ??= { id: 0, label: "", time: new Date().toISOString(), files: [] });
    const full = resolve(path);
    if (cp.files.some((f) => f.path === full)) return;
    if (cp.id === 0) {
      cp.id = this.nextId++;
      mkdirSync(this.folder(cp.id), { recursive: true });
    }
    const entry: Entry = { path: full, existed: existsSync(full) };
    if (entry.existed) {
      entry.blob = `${cp.files.length}.orig`;
      entry.mode = statSync(full).mode & 0o777;
      copyFileSync(full, join(this.folder(cp.id), entry.blob));
    }
    cp.files.push(entry);
    // The manifest is rewritten on every save, so a crash mid-batch still leaves a usable checkpoint.
    writeFileSync(join(this.folder(cp.id), "manifest.json"), JSON.stringify(cp, null, 2) + "\n");
  }

  /** Checkpoints on disk, oldest first. */
  list(): Checkpoint[] {
    return this.ids().flatMap((id) => {
      const manifest = join(this.folder(id), "manifest.json");
      return existsSync(manifest) ? [JSON.parse(readFileSync(manifest, "utf8")) as Checkpoint] : [];
    });
  }

  /** Restores the newest checkpoint's files to how they were before that batch, then removes the checkpoint. */
  undo(): UndoResult | undefined {
    const checkpoint = this.list().pop();
    if (!checkpoint) return undefined;
    const restored: string[] = [];
    const deleted: string[] = [];
    for (const f of checkpoint.files) {
      if (f.existed && f.blob) {
        mkdirSync(dirname(f.path), { recursive: true });
        copyFileSync(join(this.folder(checkpoint.id), f.blob), f.path);
        restored.push(f.path);
      } else if (existsSync(f.path)) {
        rmSync(f.path);
        deleted.push(f.path);
      }
    }
    rmSync(this.folder(checkpoint.id), { recursive: true, force: true });
    if (this.current?.id === checkpoint.id) this.current = undefined;
    return { checkpoint, restored, deleted };
  }
}
