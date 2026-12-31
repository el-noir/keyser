// The names of the project's files, so that one named in an answer can be opened with a click.
import { create } from "zustand";

interface Known {
  root: string;
  files: Set<string>;
  load: (root: string) => void;
}

let asked = 0;

export const useProjectFiles = create<Known>((set) => ({
  root: "", files: new Set(),
  load: (root) => {
    const mine = ++asked;
    void window.keyser.call("allFiles").then((all) => mine === asked && set({ root, files: new Set(all) }), () => {});
  },
}));

/** The file a piece of text names, if the project has it: "src/cart.ts", "cart.ts:12" or "./src/cart.ts". */
export function fileNamed(text: string, files: Set<string>): string | undefined {
  const name = text.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/(:\d+){1,2}$|#L\d+.*$/, "");
  if (!name || /\s/.test(name)) return undefined;
  if (files.has(name)) return name;
  // A bare name is taken when only one file has it.
  if (name.includes("/") || !name.includes(".")) return undefined;
  let found: string | undefined;
  for (const path of files) {
    if (!path.endsWith(`/${name}`)) continue;
    if (found) return undefined;
    found = path;
  }
  return found;
}
