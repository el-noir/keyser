// What is in the project, in a few lines, so that the model need not spend its first calls on looking around. Every
// call counts with a model on the person's own computer, where each can take half a minute.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "./prompt.ts";

const MADE = new Set(["node_modules", "bower_components", "dist", "build", "out", "target", "vendor", "venv", "env", "__pycache__", "coverage", "obj", "Pods"]);
const MANIFESTS = ["package.json", "pyproject.toml", "setup.py", "requirements.txt", "Cargo.toml", "go.mod", "pom.xml", "build.gradle", "build.gradle.kts", "Gemfile", "composer.json", "CMakeLists.txt", "Makefile"];
/** Names shown of one folder, and of all of them together. */
const EACH = 30;
const ALL = 150;

interface Names {
  folders: string[];
  files: string[];
}

function namesIn(dir: string): Names {
  try {
    const all = readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name));
    return { folders: all.filter((e) => e.isDirectory()).map((e) => e.name), files: all.filter((e) => !e.isDirectory()).map((e) => e.name) };
  } catch {
    return { folders: [], files: [] };
  }
}

const some = (names: string[]) => (names.length > EACH ? [...names.slice(0, EACH), `... ${names.length - EACH} more`] : names).join("  ");

/** The commands a package.json names, which is how most JavaScript projects are built and tested. */
function scripts(dir: string): string {
  try {
    const found = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { scripts?: Record<string, unknown> }).scripts ?? {};
    return Object.entries(found).slice(0, 15).map(([name, command]) => `${name}: ${String(command).slice(0, 100)}`).join("\n");
  } catch {
    return "";
  }
}

/** Empty for a folder that is not a project, such as the person's home folder: what is in there is nobody's business until it is asked about. */
export function projectOverview(cwd: string): string {
  if (!existsSync(join(projectRoot(cwd), ".git")) && !MANIFESTS.some((name) => existsSync(join(cwd, name)))) return "";
  const top = namesIn(cwd);
  let left = ALL - top.folders.length - Math.min(EACH, top.files.length);
  const lines = top.folders.slice(0, EACH).map((folder) => {
    if (MADE.has(folder) || left <= 0) return `${folder}/`;
    const { folders, files } = namesIn(join(cwd, folder));
    const names = some([...folders.map((name) => `${name}/`), ...files]);
    left -= Math.min(EACH, folders.length + files.length);
    return `${folder}/${names ? `: ${names}` : ""}`;
  });
  if (top.folders.length > EACH) lines.push(`... ${top.folders.length - EACH} more folders`);
  if (top.files.length) lines.push(some(top.files));
  if (!lines.length) return "";
  const commands = scripts(cwd);
  return `<project-files>\n${lines.join("\n")}${commands ? `\n\nScripts in package.json:\n${commands}` : ""}\n</project-files>`;
}
