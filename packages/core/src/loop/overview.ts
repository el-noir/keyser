// What is in the project, in a few lines, so that the model need not spend its first calls on looking around. Every
// call counts with a model on the person's own computer, where each can take half a minute.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { projectRoot } from "./prompt.ts";

const MADE = new Set(["node_modules", "bower_components", "dist", "build", "out", "target", "vendor", "venv", "env", "__pycache__", "coverage", "obj", "Pods"]);
const MANIFESTS = ["package.json", "pyproject.toml", "setup.py", "requirements.txt", "Cargo.toml", "go.mod", "pom.xml", "build.gradle", "build.gradle.kts", "Gemfile", "composer.json", "CMakeLists.txt", "Makefile"];
/** Names shown of one folder, and of all of them together. */
const EACH = 30;
const ALL = 150;
/** Folders looked into at most. One with more names than the second number holds data, and its names say nothing. */
const LOOKED = 100;
const DATA = 1000;

/** What is in a folder, folders first and with a slash behind them. Hidden names are left out. */
function namesIn(dir: string): string[] {
  try {
    const all = readdirSync(dir, { withFileTypes: true }).filter((e) => !/^\.|[\x00-\x1f]/.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));
    return [...all.filter((e) => e.isDirectory()).map((e) => `${e.name}/`), ...all.filter((e) => !e.isDirectory()).map((e) => e.name)];
  } catch {
    return [];
  }
}

/** Which of these paths git was told to leave out: what was made by a build, and what is meant to stay on this computer, such as keys. */
function ignored(cwd: string, paths: string[]): Set<string> {
  const r = spawnSync("git", ["-c", "core.fsmonitor=false", "check-ignore", "--stdin", "-z"], { cwd, input: paths.join("\0"), encoding: "utf8", timeout: 5000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  return new Set((r.stdout ?? "").split("\0"));
}

const some = (names: string[]) => (names.length > EACH ? [...names.slice(0, EACH), `... ${names.length - EACH} more`] : names).join("  ");

/** The commands a package.json names, which is how most JavaScript projects are built and tested. */
function scripts(dir: string): string {
  try {
    const found = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { scripts?: Record<string, unknown> }).scripts ?? {};
    return Object.entries(found).slice(0, 15).map(([name, command]) => `${name.slice(0, 40)}: ${String(command).slice(0, 100)}`).join("\n");
  } catch {
    return "";
  }
}

/** Empty for a folder that is not a project, such as the person's home folder: what is in there is nobody's business until it is asked about. */
export function projectOverview(cwd: string, home = homedir()): string {
  // Some keep the settings in their home folder in git. That does not make everything below it a project.
  const root = projectRoot(cwd);
  const git = root !== home && existsSync(join(root, ".git"));
  if (cwd === home || (!git && !MANIFESTS.some((name) => existsSync(join(cwd, name))))) return "";
  const top = namesIn(cwd);
  const inside = new Map(top.filter((name) => name.endsWith("/") && !MADE.has(name.slice(0, -1))).slice(0, LOOKED).map((folder) => [folder, namesIn(join(cwd, folder))] as const).filter(([, names]) => names.length <= DATA));
  const out = git ? ignored(cwd, [...top, ...[...inside].flatMap(([folder, names]) => names.map((name) => folder + name))]) : new Set<string>();
  const [folders, files] = [true, false].map((folder) => top.filter((name) => name.endsWith("/") === folder && !out.has(name))) as [string[], string[]];
  let left = ALL - folders.length - Math.min(EACH, files.length);
  const lines = folders.slice(0, EACH).map((folder) => {
    const names = left > 0 ? (inside.get(folder) ?? []).filter((name) => !out.has(folder + name)) : [];
    left -= Math.min(EACH, names.length);
    return `${folder}${names.length ? `: ${some(names)}` : ""}`;
  });
  if (folders.length > EACH) lines.push(`... ${folders.length - EACH} more folders`);
  if (files.length) lines.push(some(files));
  if (!lines.length) return "";
  const commands = scripts(cwd);
  return `<project-files>\n${lines.join("\n")}${commands ? `\n\nScripts in package.json:\n${commands}` : ""}\n</project-files>`;
}
