// Where memory is kept: one file about the user, and one for each project, all under the user's own folder.
import { basename, join } from "node:path";
import { projectRoot } from "@agent-harness/core/loop/prompt.ts";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import type { MemoryFiles } from "@agent-harness/tools/memory.ts";
import { sessionsDir } from "../session/store.ts";

type Env = Record<string, string | undefined>;

/** A project is the folder that holds `.git`, so every subfolder shares one memory. */
export function memoryFiles(cwd: string, env: Env = process.env): MemoryFiles {
  const dir = join(homeDir(env), "memory");
  return { user: join(dir, "you.md"), project: join(dir, "projects", `${basename(sessionsDir(projectRoot(cwd), env))}.md`) };
}
