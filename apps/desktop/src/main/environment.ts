// The environment that the engine and terminals start with.
import { execFile } from "node:child_process";

let fromShell: NodeJS.ProcessEnv = {};

/**
 * An app opened from the Dock or a Linux launcher does not get what the person set up in their shell, such as where
 * node and git are. This asks their shell once.
 */
export async function readShellEnvironment(): Promise<void> {
  if (process.platform === "win32" || process.stdout.isTTY || !process.env.SHELL) return;
  const mark = "__keyser_env__";
  const out = await new Promise<string>((resolve) => {
    execFile(process.env.SHELL!, ["-ilc", `printf %s ${mark}; env -0; printf %s ${mark}`], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (_, text) => resolve(text ?? ""));
  });
  const body = out.split(mark)[1];
  if (!body) return;
  fromShell = Object.fromEntries(body.split("\0").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
}

export function environment(): Record<string, string> {
  const env = { ...process.env, ...fromShell };
  for (const key of Object.keys(env)) if (env[key] === undefined || key.startsWith("ELECTRON_") || key === "NODE_OPTIONS") delete env[key];
  return env as Record<string, string>;
}
