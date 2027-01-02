// Keeps every file the window asks for inside the opened project.
import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const within = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/** The real path of the nearest part that exists, with the missing rest put back. */
async function real(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (e) {
    const up = dirname(path);
    if ((e as NodeJS.ErrnoException).code !== "ENOENT" || up === path) throw e;
    // A link to something that does not exist: writing to it would make that thing, wherever it is.
    if (await lstat(path).then(() => true, () => false)) throw new Error(`${path} is a link that leads nowhere.`);
    return join(await real(up), relative(up, path));
  }
}

/** The full path of something in the project. Refuses paths, and links, that lead out of it. */
export async function inside(root: string, path: string): Promise<string> {
  const full = resolve(root, path);
  const top = await realpath(root).catch(() => undefined);
  if (top === undefined) throw new Error(`The folder ${root} is not there any more. It was moved, renamed or removed.`);
  if (path.includes("\0") || !within(root, full) || !within(top, await real(full))) throw new Error(`${path} is outside this project.`);
  return full;
}

/** A path as the window names it: relative to the project, with forward slashes. */
export const named = (root: string, full: string) => relative(root, full).split(sep).join("/");
