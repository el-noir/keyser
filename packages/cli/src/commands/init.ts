// `keyser init`: has the agent read the project and write AGENTS.md, the file it reads first in every later session.
import { run } from "./run.ts";

export const INIT_PROMPT = `Write AGENTS.md at the root of this project. It is the file a coding agent reads before working here, so it must be short and true.

First look: the README, the build and package files, the CI configuration, and the folder layout. Run nothing that changes the project.

AGENTS.md must hold, in this order and with nothing else:
1. One or two sentences on what the project is.
2. The exact commands to install, build, test, lint and run it. Give the command for running a single test too. Include only commands you found in the project's own files.
3. The layout: the handful of folders that matter and what each holds.
4. Conventions a newcomer would get wrong: style rules that a linter does not enforce, naming, where new code and new tests go.
5. Anything that must not be done here, if the project says so.

Keep it under 60 lines. Do not invent rules, and do not repeat what a linter or formatter already enforces. If AGENTS.md already exists, improve it in place and keep what its authors wrote unless it is wrong. Change no other file.`;

export function init(args: string[]): Promise<number> {
  return run([...args, "--prompt", INIT_PROMPT]);
}
