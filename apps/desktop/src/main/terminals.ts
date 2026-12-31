// The terminals of one window: the person's own shell, in the project folder.
import { spawn, type IPty } from "@lydell/node-pty";
import { existsSync } from "node:fs";
import { release } from "node:os";
import { basename, delimiter, join } from "node:path";
import { environment } from "./environment.ts";

function shell(): string {
  if (process.platform !== "win32") return process.env.SHELL || (existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh");
  const newer = (process.env.Path ?? process.env.PATH ?? "").split(delimiter).filter(Boolean).map((folder) => join(folder, "pwsh.exe")).find((p) => existsSync(p));
  return newer ?? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

const size = (n: number, least: number) => Math.min(1000, Math.max(least, Math.floor(n) || least));

export class Terminals {
  #open = new Map<string, IPty>();
  #count = 0;

  constructor(private folder: string, private onData: (id: string, data: string) => void, private onEnd: (id: string, code: number) => void) {}

  open(cols: number, rows: number): { id: string; shell: string; windowsBuild?: number } {
    const id = `terminal-${++this.#count}`;
    const program = shell();
    const args = process.platform === "win32" ? ["-NoLogo"] : process.platform === "darwin" ? ["-l"] : [];
    const pty = spawn(program, args, { name: "xterm-256color", cols: size(cols, 2), rows: size(rows, 1), cwd: this.folder, env: { ...environment(), TERM_PROGRAM: "Keyser", COLORTERM: "truecolor" } });
    this.#open.set(id, pty);
    pty.onData((data) => this.onData(id, data));
    pty.onExit(({ exitCode }) => {
      if (this.#open.delete(id)) this.onEnd(id, exitCode);
    });
    return { id, shell: basename(program).replace(/\.exe$/i, ""), ...(process.platform === "win32" ? { windowsBuild: Number(release().split(".")[2]) } : {}) };
  }

  write(id: string, data: string) {
    this.#open.get(id)?.write(data);
  }

  resize(id: string, cols: number, rows: number) {
    this.#open.get(id)?.resize(size(cols, 2), size(rows, 1));
  }

  close(id: string) {
    const pty = this.#open.get(id);
    this.#open.delete(id);
    pty?.kill();
  }

  closeAll() {
    for (const id of [...this.#open.keys()]) this.close(id);
  }
}
