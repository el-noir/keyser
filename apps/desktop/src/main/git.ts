// What changed since the last commit. Only ever reads.
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import type { Diff, GitFile, GitState } from "@shared/api.ts";
import { inside } from "./paths.ts";

const MAX_OUT = 20 * 1024 * 1024;
/** Most lines of one file that are sent to the window. */
const MAX_LINES = 3000;

export function git(root: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  // A project's own git settings can name programs for git to run (a file watcher, hooks, a diff converter), and the
  // project may come from anywhere. They are off for everything the app asks.
  const safe = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=", "-c", "core.quotePath=false", ...args];
  return new Promise((resolve) => {
    execFile("git", safe, { cwd: root, encoding: "utf8", maxBuffer: MAX_OUT, timeout: 15_000, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }, (error, out) => resolve({ ok: !error, out }));
  });
}

const PLAIN = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--relative"];

/** Reads `git status --porcelain -z`. Untracked files count as new. */
export function parseStatus(out: string): { path: string; mark: GitFile["mark"]; tracked: boolean }[] {
  return out.split("\0").filter(Boolean).map((line) => {
    const code = line.slice(0, 2);
    const mark = code === "??" || code.includes("A") ? "A" : code.includes("D") ? "D" : "M";
    return { path: line.slice(3), mark, tracked: code !== "??" };
  });
}

/** Reads one file's unified diff into runs of numbered lines. */
export function parseDiff(out: string): Diff {
  const runs: Diff = [];
  let [before, after] = [0, 0];
  for (const line of out.split("\n")) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (head) {
      [before, after] = [Number(head[1]), Number(head[2])];
      runs.push([]);
      continue;
    }
    const run = runs.at(-1);
    const sign = line[0];
    if (!run || (sign !== "+" && sign !== "-" && sign !== " ")) continue;
    run.push({ sign, line: sign === "-" ? before : after, text: line.slice(1).replace(/\r$/, "") });
    if (sign !== "+") before++;
    if (sign !== "-") after++;
  }
  return runs;
}

const linesOf = (text: string) => {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

async function newFile(root: string, path: string): Promise<string[]> {
  try {
    const full = await inside(root, path);
    // Asked about before it is read: this is looked at after every step, and a file can be larger than the memory.
    if ((await stat(full)).size > 2 * 1024 * 1024) return [];
    const bytes = await readFile(full);
    return bytes.subarray(0, 8000).includes(0) ? [] : linesOf(bytes.toString("utf8"));
  } catch {
    return [];
  }
}

const hasCommit = async (root: string) => (await git(root, ["rev-parse", "--verify", "-q", "HEAD"])).ok;

export async function gitState(root: string): Promise<GitState> {
  const status = await git(root, ["status", "--porcelain", "-z", "--untracked-files=all", "--no-renames", "--", "."]);
  if (!status.ok) return { repo: false, branch: "", files: [] };
  const [prefix, branch, counts] = await Promise.all([
    git(root, ["rev-parse", "--show-prefix"]),
    git(root, ["branch", "--show-current"]),
    hasCommit(root).then((yes) => (yes ? git(root, ["diff", "HEAD", "--numstat", "-z", ...PLAIN]) : { ok: false, out: "" })),
  ]);
  // Status names files from the top of the repository, which may be above the opened folder.
  const top = prefix.out.trim();
  const lines = new Map(counts.out.split("\0").filter(Boolean).map((row) => {
    const [added, removed, path] = row.split("\t");
    return [path!, [Number(added) || 0, Number(removed) || 0] as const];
  }));
  const found = parseStatus(status.out).slice(0, 2000);
  const files = await Promise.all(found.map(async ({ path, mark }, at): Promise<GitFile> => {
    const name = path.startsWith(top) ? path.slice(top.length) : path;
    const known = lines.get(name);
    // Counting the lines of thousands of new files would hold everything up.
    const [added, removed] = known ?? [mark === "A" && at < 200 ? (await newFile(root, name)).length : 0, 0];
    return { path: name, mark, added, removed };
  }));
  return { repo: true, branch: branch.out.trim(), files };
}

export async function gitDiff(root: string, path: string): Promise<Diff> {
  await inside(root, path);
  const diff = (await hasCommit(root)) ? await git(root, ["diff", "HEAD", "-U3", ...PLAIN, "--", path]) : { ok: false, out: "" };
  const runs = diff.ok ? parseDiff(diff.out) : [];
  if (runs.length) return runs.slice(0, 200).map((run) => run.slice(0, MAX_LINES));
  const lines = await newFile(root, path);
  return lines.length ? [lines.slice(0, MAX_LINES).map((text, i) => ({ sign: "+", line: i + 1, text }))] : [];
}

export async function gitBefore(root: string, path: string): Promise<string | null> {
  await inside(root, path);
  const old = await git(root, ["show", `HEAD:./${path}`]);
  return old.ok ? old.out : null;
}
