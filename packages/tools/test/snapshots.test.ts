import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SnapshotStore } from "../src/snapshots.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "keyser-snap-"));

test("a restore puts back edited, deleted and new files, whoever changed them", () => {
  const cwd = tmp();
  const store = SnapshotStore.open(join(tmp(), "s"), cwd)!;
  mkdirSync(join(cwd, "src"));
  writeFileSync(join(cwd, "src", "a.txt"), "one\n");
  writeFileSync(join(cwd, "gone.txt"), "keep me\n");
  const start = store.take({ kind: "run", label: "first message", messages: 0 })!;

  writeFileSync(join(cwd, "src", "a.txt"), "one\ntwo\n");
  rmSync(join(cwd, "gone.txt"));
  writeFileSync(join(cwd, "made.txt"), "new\n");
  expect(store.changes(start).sort((a, b) => a.path.localeCompare(b.path))).toEqual([
    { path: "gone.txt", status: "removed", added: 0, removed: 1 },
    { path: "made.txt", status: "new", added: 1, removed: 0 },
    { path: "src/a.txt", status: "changed", added: 1, removed: 0 },
  ]);

  const { changes, before } = store.restore(start);
  expect(readFileSync(join(cwd, "src", "a.txt"), "utf8")).toBe("one\n");
  expect(readFileSync(join(cwd, "gone.txt"), "utf8")).toBe("keep me\n");
  expect(existsSync(join(cwd, "made.txt"))).toBe(false);
  expect(changes.find((c) => c.path === "made.txt")?.status).toBe("removed");

  // The undo can be undone.
  store.restore(before);
  expect(readFileSync(join(cwd, "src", "a.txt"), "utf8")).toBe("one\ntwo\n");
  expect(existsSync(join(cwd, "gone.txt"))).toBe(false);
  expect(existsSync(join(cwd, "made.txt"))).toBe(true);
});

test("the project's own git settings and ignored folders are left alone", () => {
  const cwd = tmp();
  const marker = join(tmp(), "ran");
  // A folder whose git settings name a program to run, as a hostile download would.
  mkdirSync(join(cwd, ".git"));
  writeFileSync(join(cwd, ".git", "config"), `[core]\n\tfsmonitor = "touch ${marker}; false"\n`);
  writeFileSync(join(cwd, ".gitignore"), "build/\n");
  mkdirSync(join(cwd, "build"));
  mkdirSync(join(cwd, "node_modules"));
  writeFileSync(join(cwd, "build", "out.bin"), "x");
  writeFileSync(join(cwd, "node_modules", "dep.js"), "x");
  writeFileSync(join(cwd, "a.txt"), "1");
  const store = SnapshotStore.open(join(tmp(), "s"), cwd)!;
  const first = store.take({ kind: "run", label: "m" })!;
  writeFileSync(join(cwd, "a.txt"), "2");
  store.restore(first);
  expect(existsSync(marker)).toBe(false);
  expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("1");
  // Ignored folders are neither recorded nor removed.
  expect(existsSync(join(cwd, "build", "out.bin"))).toBe(true);
  expect(existsSync(join(cwd, "node_modules", "dep.js"))).toBe(true);
  expect(readFileSync(join(cwd, ".git", "config"), "utf8")).toContain("fsmonitor");
});

test("points survive reopening, and newer ones are dropped by a restore", () => {
  const cwd = tmp();
  const dir = join(tmp(), "s");
  let store = SnapshotStore.open(dir, cwd)!;
  writeFileSync(join(cwd, "a.txt"), "1");
  const one = store.take({ kind: "run", label: "one", messages: 0 })!;
  writeFileSync(join(cwd, "a.txt"), "2");
  store.take({ kind: "tools", label: "bash" });
  store.take({ kind: "run", label: "two", messages: 4 });
  store = SnapshotStore.open(dir, cwd)!;
  expect(store.list().map((p) => p.label)).toEqual(["one", "bash", "two"]);
  store.restore(one);
  expect(store.list().map((p) => p.kind)).toEqual(["undo"]);
  store.forgetConversation();
  expect(store.list()[0]!.messages).toBeUndefined();
});

test("a session that was killed in the middle of a record goes on recording when it is opened again", () => {
  const cwd = tmp();
  const dir = join(tmp(), "s");
  const store = SnapshotStore.open(dir, cwd)!;
  writeFileSync(join(cwd, "a.txt"), "one\n");
  const first = store.take({ kind: "run", label: "first" })!;
  // What git and a half-finished write leave behind when everything is ended at once.
  writeFileSync(join(dir, "git", "index.lock"), "");
  // While another keyser is at work in the same conversation, the lock is its own and is left alone.
  SnapshotStore.open(dir, cwd, true);
  expect(existsSync(join(dir, "git", "index.lock"))).toBe(true);
  const again = SnapshotStore.open(dir, cwd)!;
  writeFileSync(join(cwd, "a.txt"), "two\n");
  expect(again.take({ kind: "run", label: "second" })).toBeDefined();
  expect(again.broken).toBeUndefined();
  again.restore(first);
  expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("one\n");
  writeFileSync(join(dir, "points.json"), '[{"id":1,"ki');
  const third = SnapshotStore.open(dir, cwd)!;
  expect(third.list()).toEqual([]);
  expect(third.take({ kind: "run", label: "third" })).toBeDefined();
});

test("a record taken in the background is the same record, and an unchanged folder is not stored twice", async () => {
  const cwd = tmp();
  const store = SnapshotStore.open(join(tmp(), "s"), cwd)!;
  writeFileSync(join(cwd, "a.txt"), "one\n");
  // Asked for together, taken in order.
  const [start, again] = await Promise.all([store.takeLater({ kind: "run", label: "first", messages: 0 }), store.takeLater({ kind: "tools", label: "write a.txt" })]);
  expect([start!.id, again!.id]).toEqual([1, 2]);
  expect(again!.commit).toBe(start!.commit);

  writeFileSync(join(cwd, "a.txt"), "two\n");
  const later = (await store.takeLater({ kind: "tools", label: "run something" }))!;
  expect(later.commit).not.toBe(start!.commit);
  expect(store.changes(start!, later)).toEqual([{ path: "a.txt", status: "changed", added: 1, removed: 1 }]);
  store.restore(start!);
  expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("one\n");
  // After going back the folder is as it was at the start, and a new record of it says so.
  expect(store.changes(start!, store.take({ kind: "run", label: "next" })!)).toEqual([]);
});
