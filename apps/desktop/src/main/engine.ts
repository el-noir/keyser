// Runs the keyser program and talks to it in JSON lines. The app holds no agent of its own: what it can do, how it asks
// and what it saves are the same as in the terminal.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";
import { calls } from "@protocol/calls.ts";
import type { ChatEvent } from "@protocol/messages.ts";
import { environment } from "./environment.ts";

/** The packaged app carries the program. While developing, it runs from this repository's source. */
export function program(): string[] {
  if (app.isPackaged) return [join(process.resourcesPath, "engine", process.platform === "win32" ? "keyser.exe" : "keyser")];
  const source = join(app.getAppPath(), "..", "..", "packages", "cli", "src", "main.ts");
  return [process.env.KEYSER_BUN ?? "bun", source];
}

/** Programs that were told to stop and have not finished saving yet. */
const stopping = new Set<Promise<void>>();

/** Resolves once every program that was told to stop has stopped. The app waits for this before it quits, so that the last of a conversation is saved. */
export const allStopped = (): Promise<unknown> | undefined => (stopping.size ? Promise.all(stopping) : undefined);

export class Engine<E = ChatEvent> {
  #child: ChildProcessWithoutNullStreams;
  #line: ReturnType<typeof calls<E>>;
  #log = "";
  #closing = false;
  #ended = false;
  #told = false;
  /** Set when it was ended for not answering, which is then the reason to give. */
  #hung = "";

  /** `patience` is how long the program may owe an answer without a sign of life before it is ended, in milliseconds. */
  constructor(args: string[], folder: string, onEvent: (event: E) => void = () => {}, patience = 60_000) {
    const [command = "", ...first] = program();
    this.#child = spawn(command, [...first, "serve", ...args], { cwd: folder, env: environment(), windowsHide: true });
    this.#line = calls<E>({
      write: (text) => void (this.#child.stdin.writable && this.#child.stdin.write(text)),
      onEvent: (event) => {
        // Its own account of why it cannot go on is the one to show, not the bare fact that it then stopped.
        if ((event as { type?: string } | null)?.type === "failed") this.#told = true;
        onEvent(event);
      },
      odd: (line) => this.#keep(`${line.slice(0, 1000)}\n`),
      onQuiet: (ms) => {
        if (ms < patience || this.#ended) return;
        this.#hung = "The Keyser engine did not answer for a long time, so it was ended.";
        this.#child.kill("SIGKILL");
      },
    });
    this.#child.stdout.setEncoding("utf8").on("data", this.#line.read);
    this.#child.stderr.setEncoding("utf8").on("data", (text: string) => this.#keep(text));
    // Writing to a program that has just ended fails here. The end itself is handled below.
    this.#child.stdin.on("error", () => {});
    const ended = (why: string) => {
      if (this.#ended) return;
      this.#ended = true;
      this.#line.end(why);
      if (!this.#closing && !this.#told) onEvent({ type: "failed", message: why } as E);
    };
    this.#child.on("error", (e) => ended((e as NodeJS.ErrnoException).code === "ENOENT" ? `The Keyser engine could not be started: ${existsSync(folder) ? `${command} was not found` : `the folder ${folder} is gone`}.` : `The Keyser engine could not be started: ${e.message}`));
    const gone = (code: number | null) => ended(this.#hung || `The Keyser engine stopped${code ? ` (code ${code})` : ""}.${code && this.#log.trim() ? ` It said: ${this.#log.trim().split("\n").slice(-3).join(" ")}` : ""}`);
    this.#child.on("close", gone);
    // Something it started can outlive it and hold its output open, and then the end above never comes.
    this.#child.on("exit", (code) => setTimeout(() => gone(code), 1000));
  }

  /** Only the end of what it printed, for the message when it stops by itself. */
  #keep(text: string) {
    this.#log = (this.#log + text).slice(-2000);
  }

  /** `first` is given the result before anything the program said after it. */
  call(method: string, params?: unknown, first?: (result: unknown) => void): Promise<unknown> {
    return this.#line.call(method, params, first);
  }

  /** While the program is at work it is watched, and not only while it owes an answer. */
  busy(on: boolean) {
    this.#line.busy(on);
  }

  /** Lets it save and stop by itself, and ends it if it has not after `patience` milliseconds. */
  close(patience = 3000) {
    if (this.#closing || this.#ended) return;
    this.#closing = true;
    this.#child.stdin.end();
    const timers = [setTimeout(() => this.#child.kill(), patience), setTimeout(() => this.#child.kill("SIGKILL"), patience + 1000)];
    const gone = new Promise<void>((resolve) => this.#child.once("exit", () => {
      timers.forEach(clearTimeout);
      stopping.delete(gone);
      resolve();
    }));
    stopping.add(gone);
  }
}
