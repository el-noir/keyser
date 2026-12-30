// Which shell runs commands. bash on Linux and macOS. On Windows, Git Bash when Git for Windows is installed,
// because models write bash far more reliably, and PowerShell otherwise, so nothing extra has to be installed.
import { existsSync } from "node:fs";
import { win32 } from "node:path";

export interface Shell {
  kind: "bash" | "powershell";
  /** The program to start. */
  path: string;
}

type Env = Record<string, string | undefined>;

function onPath(env: Env, names: string[], exists: (p: string) => boolean, skip: RegExp = /$^/): string | undefined {
  for (const dir of (env.PATH ?? env.Path ?? "").split(";").filter(Boolean)) {
    if (skip.test(dir)) continue;
    for (const name of names) {
      const full = win32.join(dir, name);
      if (exists(full)) return full;
    }
  }
  return undefined;
}

function gitBash(env: Env, exists: (p: string) => boolean): string | undefined {
  const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, "Programs")];
  for (const root of roots) {
    const full = root && win32.join(root, "Git", "bin", "bash.exe");
    if (full && exists(full)) return full;
  }
  // git.exe lives in Git\cmd or Git\bin; bash is in Git\bin either way.
  const git = onPath(env, ["git.exe"], exists);
  const beside = git && win32.join(win32.dirname(win32.dirname(git)), "bin", "bash.exe");
  if (beside && exists(beside)) return beside;
  // System32\bash.exe and the WindowsApps one start WSL, which is a different machine as far as paths go.
  return onPath(env, ["bash.exe"], exists, /\\(system32|windowsapps)\\?$/i);
}

/** `KEYSER_SHELL` overrides the choice on Windows: "bash", "powershell", or the full path of either. */
export function detectShell(platform: string = process.platform, env: Env = process.env, exists: (p: string) => boolean = existsSync): Shell {
  if (platform !== "win32") return { kind: "bash", path: "bash" };
  const powershell = (): Shell => ({ kind: "powershell", path: onPath(env, ["pwsh.exe"], exists) ?? "powershell.exe" });
  const want = env.KEYSER_SHELL?.trim();
  if (want && /^(powershell|pwsh)$/i.test(want)) return powershell();
  if (want && !/^bash$/i.test(want)) return { kind: /bash(\.exe)?$/i.test(want) ? "bash" : "powershell", path: want };
  const bash = gitBash(env, exists);
  return bash ? { kind: "bash", path: bash } : powershell();
}

let cached: Shell | undefined;
export const defaultShell = (): Shell => (cached ??= detectShell());

/** Makes PowerShell the shell for the rest of this process. The Windows sandbox needs it: Git Bash cannot start inside one. */
export function usePowerShell(env: Env = process.env): Shell {
  return (cached = detectShell("win32", { ...env, KEYSER_SHELL: "powershell" }));
}

/** Forgets the choice, so the next command looks again. For tests. */
export function resetShell(): void {
  cached = undefined;
}

/** The argv that runs one command in the shell. */
export function shellArgv(shell: Shell, command: string): string[] {
  if (shell.kind === "bash") return [shell.path, "-c", command];
  // PowerShell exits 0 after a failed program unless told otherwise, and writes in the console's code page.
  const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8\n${command}\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } exit 1 }`;
  return [shell.path, "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script];
}
