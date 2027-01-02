// The names of the project's files, so that one named in an answer can be opened with a click.
import { create } from "zustand";
import { oneAtATime } from "@/lib/turns.ts";

interface Known {
  root: string;
  files: Set<string>;
  load: (root: string) => void;
}

export const useProjectFiles = create<Known>((set) => {
  const look = oneAtATime(async (root: string) => set({ root, files: new Set(await window.keyser.call("allFiles")) }));
  return { root: "", files: new Set(), load: (root) => void look(root) };
});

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
