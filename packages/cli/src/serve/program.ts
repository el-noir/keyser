// Starts one `keyser serve chat` and speaks its lines: the hub's side of a conversation's own program.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { calls } from "@agent-harness/protocol/calls.ts";
import type { ChatEvent } from "@agent-harness/protocol/messages.ts";
import { selfCommand } from "@agent-harness/security/bridge.ts";

/** How long a program that was asked to save and stop is given before it is told again, and then before it is ended. */
const PATIENCE_MS = 3000;

/** What the hub hears from a conversation's program. */
export interface Hears {
  event: (event: ChatEvent) => void;
  /** It ended although nobody asked it to, and gave no account of its own. */
  stopped: (why: string) => void;
  /** It owes an answer and has said nothing for this long. 0 once it is heard from again. */
  quiet: (ms: number) => void;
}

export interface Program {
  pid?: number;
  call: (method: string, params?: unknown) => Promise<unknown>;
  /** Whether work is going on in it, during which it is watched. */
  busy: (on: boolean) => void;
  /** The requests it has not answered, by name. */
  open: () => string[];
  /** Lets it save and stop. Resolves when it has ended. */
  end: () => Promise<void>;
  /** Ends it at once, with everything it started. */
  kill: (why: string) => void;
}

export type StartChat = (args: string[], folder: string, hears: Hears) => Program;

/** Ends a program and everything it started. A command it was running would otherwise run on with nobody to stop it. */
function endTree(pid: number) {
  if (process.platform === "win32") return void spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  const rows = (spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 5000 }).stdout ?? "").split("\n").map((row) => row.trim().split(/\s+/).map(Number));
  const all = [pid];
  for (let i = 0; i < all.length; i++) all.push(...rows.filter(([, parent]) => parent === all[i]).map(([child]) => child!));
  for (const one of all) {
    try {
      process.kill(one, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

function spawn(args: string[], cwd: string) {
  const command = selfCommand();
  try {
    return Bun.spawn([...command, "serve", "chat", ...args], { cwd, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
  } catch (e) {
    // An update that is putting a new program in its place, or one that was removed while this one still runs.
    if (command.every((file) => existsSync(file))) throw e;
    throw new Error("Keyser's own program is not where it was. It may be in the middle of an update. Start Keyser again, and if that does not help, install it again.");
  }
}

export const startProgram: StartChat = (args, folder, hears) => {
  const child = spawn(args, folder);
  let log = "";
  let told = false;
  let ending = false;
  let ended = false;
  let killed = "";
  /** Only the end of what it printed, for the message when it stops by itself. */
  const keep = (text: string) => void (log = (log + text).slice(-2000));
  const line = calls<ChatEvent>({
    write: (text) => {
      child.stdin.write(text);
      // A program that has just ended cannot be written to. Its end is what fails the request.
      void Promise.resolve(child.stdin.flush()).catch(() => {});
    },
    onEvent: (event) => {
      if (event.type === "failed") told = true;
      hears.event(event);
    },
    odd: (text) => keep(`${text.slice(0, 1000)}\n`),
    onQuiet: (ms) => hears.quiet(ms),
  });
  const pump = async (stream: ReadableStream<Uint8Array>, use: (text: string) => void) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) use(decoder.decode(chunk, { stream: true }));
  };
  // What it printed is read to the end, but not for ever: something it started can outlive it and hold its output open.
  const printed = Promise.all([pump(child.stdout, line.read), pump(child.stderr, keep)]).catch(() => {});
  const done = child.exited.then(() => Promise.race([printed, Bun.sleep(1000)])).then(() => {
    ended = true;
    const code = child.exitCode;
    const why = killed || `The Keyser engine stopped${code ? ` (code ${code})` : ""}.${code && log.trim() ? ` It said: ${log.trim().split("\n").slice(-3).join(" ")}` : ""}`;
    line.end(why);
    // Its own account of why it cannot go on is the one to show, not the bare fact that it then stopped.
    if (!ending && !told) hears.stopped(why);
  });
  return {
    pid: child.pid,
    call: (method, params) => line.call(method, params),
    busy: line.busy,
    open: line.open,
    end: () => {
      if (!ending && !ended) {
        ending = true;
        try {
          void Promise.resolve(child.stdin.end()).catch(() => {});
        } catch {
          // Already closed.
        }
        // Closing its input asks it to save and stop. One that does not is told once more, and then ended: one that
        // hangs takes no notice of being told.
        const timers = [setTimeout(() => child.kill(), PATIENCE_MS), setTimeout(() => endTree(child.pid), 2 * PATIENCE_MS)];
        void done.then(() => timers.forEach(clearTimeout));
      }
      return done;
    },
    kill: (why) => {
      if (ended) return;
      killed ||= why;
      endTree(child.pid);
    },
  };
};
