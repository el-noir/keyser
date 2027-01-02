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

/** Letters that may be on their way to the window before the program that prints them waits, and when it goes on again. */
const AHEAD = 1_000_000;
const BEHIND = 200_000;

export class Terminals {
  #open = new Map<string, IPty>();
  /** Letters sent to the window and not drawn yet. Without an end to that, a flood of output is thrown away there. */
  #ahead = new Map<string, number>();
  #count = 0;

  constructor(private folder: string, private onData: (id: string, data: string) => void, private onEnd: (id: string, code: number) => void) {}

  open(cols: number, rows: number): { id: string; shell: string; windowsBuild?: number } {
    if (!existsSync(this.folder)) throw new Error(`the folder ${this.folder} is not there any more.`);
    const id = `terminal-${++this.#count}`;
    const program = shell();
    const args = process.platform === "win32" ? ["-NoLogo"] : process.platform === "darwin" ? ["-l"] : [];
    const pty = spawn(program, args, { name: "xterm-256color", cols: size(cols, 2), rows: size(rows, 1), cwd: this.folder, env: { ...environment(), TERM_PROGRAM: "Keyser", COLORTERM: "truecolor" } });
    this.#open.set(id, pty);
    pty.onData((data) => {
      const ahead = (this.#ahead.get(id) ?? 0) + data.length;
      this.#ahead.set(id, ahead);
      if (ahead > AHEAD) pty.pause();
      this.onData(id, data);
    });
    pty.onExit(({ exitCode }) => {
      this.#ahead.delete(id);
      if (this.#open.delete(id)) this.onEnd(id, exitCode);
    });
    return { id, shell: basename(program).replace(/\.exe$/i, ""), ...(process.platform === "win32" ? { windowsBuild: Number(release().split(".")[2]) } : {}) };
  }

  write(id: string, data: string) {
    this.#open.get(id)?.write(data);
  }

  seen(id: string, letters: number) {
    const ahead = this.#ahead.get(id);
    if (ahead === undefined || !(letters > 0)) return;
    this.#ahead.set(id, Math.max(0, ahead - letters));
    if (ahead - letters < BEHIND) this.#open.get(id)?.resume();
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
