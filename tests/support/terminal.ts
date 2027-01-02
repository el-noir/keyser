// keyser in a real terminal, for tests that type, close the window, send a signal or pull the plug. Bun opens a
// pseudo-terminal on Linux and macOS only, so tests that use this are skipped on Windows.
import type { desk } from "./keyser.ts";

export const NO_TERMINAL = process.platform === "win32";

const plain = (text: string) => text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, "");

interface Pty {
  terminal: { write(text: string): void; close(): void; resize(cols: number, rows: number): void };
  exitCode: number | null;
  exited: Promise<number>;
  pid: number;
  kill(signal?: NodeJS.Signals): void;
}

/** Starts `argv` in a terminal of its own. What it draws is kept as plain text. */
export function inTerminal(argv: string[], opts: { cwd: string; env: Record<string, string>; cols?: number; rows?: number }) {
  let raw = "";
  const proc = Bun.spawn(argv, {
    cwd: opts.cwd,
    env: { TERM: "xterm-256color", ...opts.env },
    terminal: { cols: opts.cols ?? 110, rows: opts.rows ?? 40, data: (_t: unknown, chunk: Uint8Array) => void (raw += Buffer.from(chunk).toString()) },
  } as never) as unknown as Pty;
  const shown = () => plain(raw);
  return {
    proc,
    shown,
    raw: () => raw,
    type: (text: string) => proc.terminal.write(text),
    /** Waits until this is on the screen, looking only at what was drawn after `from` characters. */
    async sees(text: string, from = 0, ms = 20_000): Promise<boolean> {
      for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(40)) {
        if (shown().slice(from).includes(text)) return true;
        if (proc.exitCode !== null) break;
      }
      await Bun.sleep(100);
      return shown().slice(from).includes(text);
    },
    /** The exit code, or undefined when it is still running after `ms`. */
    ends: (ms = 15_000) => Promise.race([proc.exited, Bun.sleep(ms).then(() => undefined)]),
  };
}

/** A session in a terminal, past its greeting and ready for a message. */
export async function session(d: ReturnType<typeof desk>, args: string[] = [], env: Record<string, string> = {}) {
  const t = inTerminal(d.argv(["--model", "lab/small", "--approvals", "full-auto", "--sandbox", "off", ...args]), { cwd: d.project, env: d.env(env) });
  if (!args.includes("--plain") && !(await t.sees("shift+tab"))) throw new Error(`The session did not open:\n${t.shown()}`);
  await Bun.sleep(200);
  return t;
}
