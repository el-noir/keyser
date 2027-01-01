// Runs the keyser program and talks to it in JSON lines. The app holds no agent of its own: what it can do, how it asks
// and what it saves are the same as in the terminal.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";
import { lineReader, toLine } from "@protocol/lines.ts";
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
  #waiting = new Map<number, { resolve: (value: unknown) => void; reject: (e: Error) => void }>();
  #count = 0;
  #log = "";
  #closing = false;
  #ended = false;
  #told = false;

  constructor(args: string[], folder: string, onEvent: (event: E) => void = () => {}) {
    const [command = "", ...first] = program();
    this.#child = spawn(command, [...first, "serve", ...args], { cwd: folder, env: environment(), windowsHide: true });
    const read = lineReader<{ id: number; result: unknown } | { id: number; error: string } | { event: unknown }>((message) => {
      if ("event" in message) {
        // Its own account of why it cannot go on is the one to show, not the bare fact that it then stopped.
        if ((message.event as { type?: string }).type === "failed") this.#told = true;
        return onEvent(message.event as E);
      }
      const call = this.#waiting.get(message.id);
      this.#waiting.delete(message.id);
      if ("error" in message) call?.reject(new Error(message.error));
      else call?.resolve(message.result);
    }, (line) => this.#keep(line));
    this.#child.stdout.setEncoding("utf8").on("data", read);
    this.#child.stderr.setEncoding("utf8").on("data", (text: string) => this.#keep(text));
    // Writing to a program that has just ended fails here. The end itself is handled below.
    this.#child.stdin.on("error", () => {});
    const ended = (why: string) => {
      if (this.#ended) return;
      this.#ended = true;
      for (const { reject } of this.#waiting.values()) reject(new Error(why));
      this.#waiting.clear();
      if (!this.#closing && !this.#told) onEvent({ type: "failed", message: why } as E);
    };
    this.#child.on("error", (e) => ended((e as NodeJS.ErrnoException).code === "ENOENT" ? `The Keyser engine could not be started: ${existsSync(folder) ? `${command} was not found` : `the folder ${folder} is gone`}.` : `The Keyser engine could not be started: ${e.message}`));
    this.#child.on("close", (code) => ended(`The Keyser engine stopped${code ? ` (code ${code})` : ""}.${this.#log.trim() ? ` It said: ${this.#log.trim().split("\n").slice(-3).join(" ")}` : ""}`));
  }

  /** Only the end of what it printed, for the message when it stops by itself. */
  #keep(text: string) {
    this.#log = (this.#log + text).slice(-2000);
  }

  call(method: string, params?: unknown): Promise<unknown> {
    if (this.#ended) return Promise.reject(new Error("The Keyser engine is not running."));
    return new Promise((resolve, reject) => {
      const id = ++this.#count;
      this.#waiting.set(id, { resolve, reject });
      this.#child.stdin.write(toLine({ id, method, params }));
    });
  }

  /** Lets it save and stop by itself, and ends it if it has not after `patience` milliseconds. */
  close(patience = 3000) {
    if (this.#closing || this.#ended) return;
    this.#closing = true;
    this.#child.stdin.end();
    const timer = setTimeout(() => this.#child.kill(), patience);
    const gone = new Promise<void>((resolve) => this.#child.once("close", () => {
      clearTimeout(timer);
      stopping.delete(gone);
      resolve();
    }));
    stopping.add(gone);
  }
}
