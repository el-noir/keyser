// The two lines under the composer: what is in use, and the keys worth remembering.
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Component } from "@earendil-works/pi-tui";
import type { ApprovalMode } from "../session/approvals.ts";
import { spread } from "./panel.ts";
import { accent, cyan, dim, green, yellow } from "../style/theme.ts";

/** The branch checked out in the repository holding `cwd`, read from git's own files. */
export function gitBranch(cwd: string): string | undefined {
  for (let dir = cwd; ; dir = dirname(dir)) {
    try {
      let git = join(dir, ".git");
      if (existsSync(git)) {
        // A worktree or submodule has a file here that points at the real folder.
        if (statSync(git).isFile()) git = join(dir, readFileSync(git, "utf8").replace(/^gitdir:\s*/, "").trim());
        const head = readFileSync(join(git, "HEAD"), "utf8").trim();
        return head.startsWith("ref: refs/heads/") ? head.slice(16) : head.slice(0, 7);
      }
    } catch {
      return undefined;
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/** The folder with the home directory shortened to ~. */
export function shortPath(path: string, home = homedir()): string {
  return home && (path === home || path.startsWith(home + "/") || path.startsWith(home + "\\")) ? `~${path.slice(home.length)}` : path;
}

/** The mode as a coloured badge. Made when asked for, so it follows a change of theme. */
export const modeBadge = (mode: ApprovalMode): string => (mode === "ask" ? green("● asks first") : mode === "auto-edit" ? cyan("● edits freely") : yellow("● never asks"));

export interface FooterFacts {
  model: string;
  /** The effort level in force, when the model has one. */
  effort?: string | undefined;
  mode: ApprovalMode;
  sandboxed: boolean;
  /** Set when another program does the work under its own rules. Shown in place of the sandbox. */
  ownRules?: string | undefined;
  folder: string;
  branch: string | undefined;
  /** Tokens and cost so far, or empty. */
  usage: string;
}

export class Footer implements Component {
  constructor(private facts: () => FooterFacts) {}

  invalidate(): void {}

  render(width: number): string[] {
    const f = this.facts();
    const room = width - 2;
    const place = `${shortPath(f.folder)}${f.branch ? ` (${f.branch})` : ""}`;
    const top = spread(`${accent(f.model)}${f.effort ? dim(` · ${f.effort}`) : ""}  ${modeBadge(f.mode)}  ${f.ownRules ? dim(f.ownRules) : f.sandboxed ? dim("sandboxed") : yellow("no sandbox")}`, dim(f.usage), room);
    const bottom = spread(dim(place), dim("/ commands · @ files · shift+tab mode · esc stop"), room);
    return [` ${top}`, ` ${bottom}`];
  }
}
