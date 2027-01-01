// Snapshots: the whole project folder is recorded before each step that can change it, so anything the agent did,
// with its file tools or with a command, can be put back. The record is a git repository of keyser's own, kept outside
// the project. It never reads the project's git settings, so nothing in the folder can make it run a program.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeWhole } from "@agent-harness/core/write.ts";

export interface Snapshot {
  id: number;
  /** "run": taken when the user sent a message. "tools": before a step that changes things. "undo": before a restore, so it can be reversed. */
  kind: "run" | "tools" | "undo";
  label: string;
  time: string;
  commit: string;
  /** How long the conversation was at that moment. Absent once a summary replaced that part of it. */
  messages?: number;
}

export interface Change {
  path: string;
  /** "new", "changed" or "removed", going from the older state to the newer one. */
  status: "new" | "changed" | "removed";
  added: number;
  removed: number;
}

/** Folders that are rebuilt, not written, and can hold hundreds of thousands of files. A project's own .gitignore adds to these. */
const SKIPPED = ["node_modules/", ".venv/", "venv/", "__pycache__/", ".git/"];
const FIRST_MS = 60_000;
const LATER_MS = 30_000;

export class SnapshotStore {
  private points: Snapshot[] = [];
  /** Set when snapshots stopped working mid-session, in words for the user. */
  broken: string | undefined;
  private gitDir: string;
  private indexFile: string;
  private globalConfig: string;

  private constructor(readonly dir: string, readonly cwd: string) {
    this.gitDir = join(dir, "git");
    this.indexFile = join(dir, "points.json");
    this.globalConfig = join(dir, "gitconfig");
  }

  /** Opens the store for one session, creating it if needed. Undefined where git is not installed. `shared` when another keyser is at work in it right now. */
  static open(dir: string, cwd: string, shared = false): SnapshotStore | undefined {
    const store = new SnapshotStore(dir, cwd);
    try {
      if (spawnSync("git", ["--version"], { stdio: "ignore", timeout: 10_000, windowsHide: true }).status !== 0) return undefined;
      mkdirSync(dir, { recursive: true });
      if (!existsSync(store.globalConfig)) writeFileSync(store.globalConfig, "");
      if (!existsSync(join(store.gitDir, "HEAD"))) {
        if (store.git(["init", "-q"], LATER_MS).status !== 0) return undefined;
        mkdirSync(join(store.gitDir, "info"), { recursive: true });
        writeFileSync(join(store.gitDir, "info", "exclude"), SKIPPED.join("\n") + "\n");
      }
      // Git leaves this behind when it is ended in the middle of a record, and then refuses every later one. Nobody else
      // is at work in this store, so whoever made it is gone.
      if (!shared) rmSync(join(store.gitDir, "index.lock"), { force: true });
      try {
        if (existsSync(store.indexFile)) store.points = JSON.parse(readFileSync(store.indexFile, "utf8")) as Snapshot[];
      } catch {
        // Half-written. What came before cannot be found any more, and what comes now is recorded again.
      }
      return store;
    } catch {
      return undefined;
    }
  }

  /** Our own settings only: no monitors, hooks, filters or line-ending changes, and no cleanup that could drop a snapshot. */
  private argv(args: string[]): string[] {
    return ["--git-dir", this.gitDir, "--work-tree", this.cwd, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "gc.auto=0", "-c", "core.quotepath=false", "-c", "user.name=keyser", "-c", "user.email=keyser@localhost", "-c", "commit.gpgsign=false", ...args];
  }

  private env() {
    return { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: this.globalConfig, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
  }

  private git(args: string[], timeout: number, input?: string) {
    return spawnSync("git", this.argv(args), { cwd: this.cwd, encoding: "utf8", timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...(input === undefined ? {} : { input }), env: this.env() });
  }

  /** The same command without holding the program still, so a model call can be on its way meanwhile. */
  private run(args: string[], timeout = LATER_MS): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn("git", this.argv(args), { cwd: this.cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: this.env() });
      let out = "";
      let err = "";
      const timer = setTimeout(() => child.kill(), timeout);
      child.stdout.setEncoding("utf8").on("data", (text: string) => (out += text));
      child.stderr.setEncoding("utf8").on("data", (text: string) => (err += text));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(out);
        else reject(new Error(err.trim().split("\n")[0] || `git ${args[0]} ${code === null ? "took too long" : "failed"}`));
      });
    });
  }

  private must(args: string[], timeout = LATER_MS): string {
    const r = this.git(args, timeout);
    if (r.error || r.status !== 0) throw new Error((r.error?.message ?? r.stderr ?? "").trim().split("\n")[0] || `git ${args[0]} failed`);
    return r.stdout;
  }

  private save(): void {
    writeWhole(this.indexFile, JSON.stringify(this.points));
  }

  list(): Snapshot[] {
    return [...this.points];
  }

  /** The folder's state at the newest record, so a folder that has not changed since is not recorded twice. */
  private newest: { tree: string; commit: string } | undefined;

  private add(point: { kind: Snapshot["kind"]; label: string; messages?: number }, commit: string): Snapshot {
    const snapshot: Snapshot = { id: (this.points.at(-1)?.id ?? 0) + 1, kind: point.kind, label: point.label.trim().split("\n")[0]!.slice(0, 120), time: new Date().toISOString(), commit, ...(point.messages === undefined ? {} : { messages: point.messages }) };
    this.points.push(snapshot);
    this.save();
    return snapshot;
  }

  private stop(e: unknown): undefined {
    this.broken = `Snapshots are off for this session: ${e instanceof Error ? e.message : String(e)}. /undo covers file edits only.`;
    return undefined;
  }

  /** Records the folder as it is now. Returns undefined, and stops for the session, if the folder is too large or git fails. */
  take(point: { kind: Snapshot["kind"]; label: string; messages?: number }): Snapshot | undefined {
    if (this.broken) return undefined;
    try {
      this.must(["add", "-A", "--", "."], this.points.length ? LATER_MS : FIRST_MS);
      const tree = this.must(["write-tree"]).trim();
      if (this.newest?.tree !== tree) {
        const commit = this.must(["commit-tree", tree, "-m", point.kind]).trim();
        this.must(["update-ref", `refs/keyser/${(this.points.at(-1)?.id ?? 0) + 1}`, commit]);
        this.newest = { tree, commit };
      }
      return this.add(point, this.newest.commit);
    } catch (e) {
      return this.stop(e);
    }
  }

  private queue: Promise<unknown> = Promise.resolve();

  /**
   * The same record, taken while the program carries on. Records are taken one after the other, in the order asked.
   * Nothing may change the folder until the promise settles.
   */
  takeLater(point: { kind: Snapshot["kind"]; label: string; messages?: number }): Promise<Snapshot | undefined> {
    const taken = this.queue.then(async () => {
      if (this.broken) return undefined;
      try {
        await this.run(["add", "-A", "--", "."], this.points.length ? LATER_MS : FIRST_MS);
        const tree = (await this.run(["write-tree"])).trim();
        if (this.newest?.tree !== tree) {
          const commit = (await this.run(["commit-tree", tree, "-m", point.kind])).trim();
          await this.run(["update-ref", `refs/keyser/${(this.points.at(-1)?.id ?? 0) + 1}`, commit]);
          this.newest = { tree, commit };
        }
        return this.add(point, this.newest.commit);
      } catch (e) {
        return this.stop(e);
      }
    });
    this.queue = taken;
    return taken;
  }

  /** What differs between two recorded states, or between one and the folder as it is now. */
  changes(from: Snapshot, to?: Snapshot): Change[] {
    let target = to?.commit;
    if (!target) {
      this.must(["add", "-A", "--", "."]);
      target = this.must(["write-tree"]).trim();
    }
    const changes = new Map<string, Change>();
    const status = this.must(["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--name-status", "-z", from.commit, target]).split("\0");
    for (let i = 0; i + 1 < status.length; i += 2) {
      changes.set(status[i + 1]!, { path: status[i + 1]!, status: status[i] === "A" ? "new" : status[i] === "D" ? "removed" : "changed", added: 0, removed: 0 });
    }
    for (const line of this.must(["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--numstat", "-z", from.commit, target]).split("\0")) {
      const [added, removed, path] = line.split("\t");
      const change = path ? changes.get(path) : undefined;
      if (change) Object.assign(change, { added: Number(added) || 0, removed: Number(removed) || 0 });
    }
    return [...changes.values()];
  }

  /** One file as it was at a recorded state, or undefined if it did not exist then. */
  fileAt(at: Snapshot, path: string): Buffer | undefined {
    const r = spawnSync("git", ["--git-dir", this.gitDir, "cat-file", "blob", `${at.commit}:${path}`], { timeout: LATER_MS, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : undefined;
  }

  /**
   * Puts the folder back to a recorded state. The state it had just before is recorded first, so the restore can
   * itself be reversed. Points newer than `to` are dropped. Returns what changed on disk.
   */
  restore(to: Snapshot): { changes: Change[]; before: Snapshot } {
    const before = this.take({ kind: "undo", label: `before going back to "${to.label}"` });
    if (!before) throw new Error(this.broken ?? "The folder could not be recorded.");
    const changes = this.changes(before, to);
    // reset --hard writes every recorded file back and removes the ones that did not exist then.
    this.must(["reset", "-q", "--hard", to.commit]);
    this.points = [...this.points.filter((p) => p.id < to.id || (p.kind === "undo" && p.id < before.id)), before];
    this.save();
    return { changes, before };
  }

  /** The newest point of a kind, if any. */
  latest(kind: Snapshot["kind"]): Snapshot | undefined {
    return this.points.findLast((p) => p.kind === kind);
  }

  /** Forgets one point without touching the folder. */
  drop(id: number): void {
    this.points = this.points.filter((p) => p.id !== id);
    this.save();
  }

  /** After a summary replaced the conversation, earlier points can still restore files but not the conversation. */
  forgetConversation(): void {
    for (const p of this.points) delete p.messages;
    this.save();
  }
}
