// Starts the real keyser program, as a person would from a terminal, with its own home folder so nothing of the
// machine's real setup is read or changed.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ahArgv, childEnv, removeDir, tmp } from "../../packages/core/test/helpers.ts";
import { standin } from "./standin.ts";

const KEYSER = ahArgv(join(import.meta.dir, "..", "..", "packages", "cli", "bin"));

export interface Result {
  stdout: string;
  stderr: string;
  code: number;
}

/** One person's machine for one test: a home folder, a project folder and a provider that answers. */
export function desk() {
  const home = tmp("keyser-e2e-home-");
  const project = tmp("keyser-e2e-project-");
  const model = standin();
  writeFileSync(join(home, "providers.json"), JSON.stringify({ lab: { wire: "openai", baseUrl: model.url }, claudelab: { wire: "anthropic", baseUrl: model.url, keyEnv: "LAB_KEY" } }));
  return {
    home,
    project,
    model,
    file: (name: string, text: string) => writeFileSync(join(project, name), text),
    argv: (args: string[]) => [...KEYSER, ...args],
    env: (env: Record<string, string> = {}) => childEnv(home, { KEYSER_HOME: home, ...env }),
    /** The same command line and environment, for a test that must start the program itself, to stop it part-way. */
    spawn: (args: string[], env: Record<string, string> = {}) => Bun.spawn([...KEYSER, ...args], { cwd: project, stdin: "ignore", stdout: "ignore", stderr: "pipe", env: childEnv(home, { KEYSER_HOME: home, ...env }) }),
    async keyser(args: string[], input?: string, env: Record<string, string> = {}): Promise<Result> {
      const proc = Bun.spawn([...KEYSER, ...args], { cwd: project, stdin: input === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe", env: childEnv(home, { KEYSER_HOME: home, ...env }) });
      if (input !== undefined && typeof proc.stdin !== "number") {
        proc.stdin!.write(input);
        proc.stdin!.end();
      }
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      return { stdout, stderr, code };
    },
    close() {
      model.stop();
      removeDir(home);
      removeDir(project);
    },
  };
}
