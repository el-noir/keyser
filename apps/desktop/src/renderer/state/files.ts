// The project's files as the window knows them: the open folders, what changed in git, and edits not saved yet.
import { create } from "zustand";
import type { Entry, GitMark, GitState } from "@shared/api.ts";
import { errorText } from "@/lib/words.ts";
import { attempt, say } from "./app.ts";

interface FilesState {
  /** The contents of every folder that has been opened, by path. The project itself is "". */
  folders: Record<string, Entry[]>;
  open: Record<string, true>;
  selected: string;
  git: GitState;
  marks: Record<string, GitMark>;
  unsaved: Record<string, true>;
  /** Goes up whenever something may have changed on disk. */
  tick: number;
  reset: () => void;
  load: (folder: string) => Promise<void>;
  toggle: (folder: string, open?: boolean) => void;
  select: (path: string) => void;
  /** Opens every folder above a file, so that it can be seen in the tree. */
  show: (path: string) => void;
  changed: (folders: string[]) => void;
  refresh: () => void;
  setUnsaved: (path: string, unsaved: boolean) => void;
}

const NONE: GitState = { repo: false, branch: "", files: [] };
let pending: ReturnType<typeof setTimeout> | undefined;

export const useFiles = create<FilesState>((set, get) => {
  /** The .git folder is watched too, so a commit made in a terminal shows at once. */
  const watch = () => void window.keyser.call("watch", { folders: ["", ".git", ...Object.keys(get().open)] }).catch(() => {});

  const readGit = async () => {
    const git = await window.keyser.call("gitState").catch(() => NONE);
    set({ git, marks: Object.fromEntries(git.files.map((f) => [f.path, f.mark])) });
  };

  return {
    folders: {}, open: {}, selected: "", git: NONE, marks: {}, unsaved: {}, tick: 0,
    reset: () => {
      clearTimeout(pending);
      set({ folders: {}, open: {}, selected: "", git: NONE, marks: {}, unsaved: {}, tick: 0 });
      void get().load("");
      void readGit();
      watch();
    },
    load: async (folder) => {
      try {
        const entries = await window.keyser.call("list", { folder });
        set((s) => ({ folders: { ...s.folders, [folder]: entries } }));
      } catch (e) {
        // Of the project itself there is none above, and every chat in it is stuck until it is back.
        if (!folder) return say(errorText(e));
        // The folder is gone. The one above it lists what is left.
        set((s) => {
          const { [folder]: _, ...folders } = s.folders;
          const { [folder]: __, ...open } = s.open;
          return { folders, open };
        });
      }
    },
    toggle: (folder, open = !get().open[folder]) => {
      set((s) => {
        const { [folder]: _, ...rest } = s.open;
        return { open: open ? { ...rest, [folder]: true } : rest };
      });
      if (open) void get().load(folder);
      watch();
    },
    select: (selected) => set({ selected }),
    show: (path) => {
      const parts = path.split("/").slice(0, -1);
      parts.forEach((_, i) => {
        const folder = parts.slice(0, i + 1).join("/");
        if (!get().open[folder]) get().toggle(folder, true);
      });
      set({ selected: path });
    },
    changed: (folders) => {
      for (const folder of folders) if (folder === "" || get().open[folder]) void get().load(folder);
      get().refresh();
    },
    refresh: () => {
      clearTimeout(pending);
      pending = setTimeout(() => {
        set((s) => ({ tick: s.tick + 1 }));
        void readGit();
      }, 150);
    },
    setUnsaved: (path, unsaved) => {
      if (Boolean(get().unsaved[path]) === unsaved) return;
      set((s) => {
        const { [path]: _, ...rest } = s.unsaved;
        return { unsaved: unsaved ? { ...rest, [path]: true } : rest };
      });
      void window.keyser.call("unsaved", { count: Object.keys(get().unsaved).length });
    },
  };
});

/** Creates, renames or removes something, then lists the folders it touched again. */
export async function onDisk(work: Promise<unknown>, ...folders: string[]): Promise<boolean> {
  const done = (await attempt(work.then(() => true))) ?? false;
  useFiles.getState().changed(folders);
  return done;
}
