// The way out. However keyser comes to an end, by a signal, by the window being closed or by a fault nobody foresaw,
// the same things happen: what is open is saved and stopped, the terminal is put back, and one plain line says how
// to carry on.
import { mkdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { release } from "node:os";
import { isatty } from "node:tty";
import { join } from "node:path";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import pkg from "../../package.json" with { type: "json" };

/** Saves and stops one thing. Returns what the person should know about it, in a sentence, or nothing. */
export type Closer = () => Promise<string | undefined> | string | undefined;

const closers: Closer[] = [];
let stopWork: (() => void) | undefined;
let going: number | undefined;

/** Called before the program ends, newest first, also when it ends on a signal or a fault. */
export function onLeaving(close: Closer): void {
  closers.push(close);
}

/** True once the program is on its way out. Whatever else would end it waits for that. */
export const leaving = () => going !== undefined;

/** True when it ends under work that nobody asked to stop. Ctrl+C is someone asking. */
export const cutShort = () => going !== undefined && going !== 130;

/** Written straight away, as the program is about to end. The terminal may be gone already. */
function tell(text: string): void {
  try {
    writeSync(2, text + "\n");
  } catch {
    // Nobody is there to read it.
  }
}

/** Something that hangs on its way out is not waited for longer than this. */
const PATIENCE_MS = 5000;
/** A single task has nothing to close. Told to stop, it stops its own commands, writes its records and ends by itself. */
const ALONE_MS = 10_000;

/** Ends the program in good order. `why` is for someone who did not ask for it, as a whole sentence. */
export async function leave(code: number, why?: string): Promise<void> {
  if (leaving()) return;
  going = code;
  setTimeout(() => process.exit(code), closers.length ? PATIENCE_MS : ALONE_MS);
  stopWork?.();
  if (!closers.length) return;
  const words = why ? [why] : [];
  for (const close of [...closers].reverse()) {
    try {
      const said = await close();
      if (said) words.push(said);
    } catch {
      // One thing that will not close is no reason to leave the next one open.
    }
  }
  if (words.length) tell(`keyser: ${words.join(" ")}`);
  process.exit(code);
}

/** Keeps what is needed to find a fault, and returns where. The command line is left out: it can hold a whole task. */
function record(error: unknown): string | undefined {
  const at = new Date().toISOString();
  const path = join(homeDir(), "logs", `crash-${at.replace(/[:.]/g, "-")}.txt`);
  const e = error instanceof Error ? error : new Error(String(error));
  try {
    mkdirSync(join(homeDir(), "logs"), { recursive: true, mode: 0o700 });
    writeFileSync(path, [`time      ${at}`, `keyser    ${pkg.version}`, `system    ${process.platform} ${release()} ${process.arch}`, `command   ${/^[a-z][a-z-]*$/.test(process.argv[2] ?? "") ? process.argv[2] : "(a session)"}`, "", e.stack ?? e.message, ...(e.cause ? ["", `because of: ${e.cause instanceof Error ? (e.cause.stack ?? e.cause.message) : String(e.cause)}`] : []), ""].join("\n"), { mode: 0o600 });
    return path;
  } catch {
    return undefined;
  }
}

function crashed(error: unknown): void {
  if (leaving()) return;
  // A full disk is not a fault, and a session says so itself when it cannot save. Whatever was being written is missed.
  if (closers.length && ["ENOSPC", "EDQUOT"].includes(String((error as { code?: unknown } | undefined)?.code))) return;
  const path = record(error);
  const why = `Something went wrong inside keyser, so it stopped. ${path ? `The details are in ${path}.` : `It said: ${error instanceof Error ? error.message : String(error)}`}`;
  if (closers.length) return void leave(1, why);
  stopWork?.();
  tell(`keyser: ${why}`);
  process.exit(1);
}

/** Whoever started keyser asked for it to outlive the terminal, as `nohup` does. */
function outlivesTerminal(): boolean {
  try {
    const ignored = /^SigIgn:\s*([0-9a-f]+)/m.exec(readFileSync("/proc/self/status", "utf8"))?.[1];
    if (ignored) return (Number.parseInt(ignored.slice(-1), 16) & 1) === 1;
  } catch {
    // Only Linux has this file. Elsewhere a program that no longer has the terminal for anything was sent away from it.
  }
  return ![0, 1, 2].some(isatty);
}

/** For the whole program, from its first moment: a fault ends it in good order, and so does losing whoever was listening. */
export function watchForFaults(): void {
  process.on("uncaughtException", crashed);
  process.on("unhandledRejection", crashed);
  // The window was closed, or the program this one was writing to has ended. Without work to stop there is nothing to do.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => stopWork && void leave(129));
  // A list to choose from, or a key being typed: killed by the signal itself, it would leave the terminal without a
  // cursor. Ending of its own accord puts that back. Whoever has more to do on a signal says so, and then this is not it.
  if (!isatty(0)) return;
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
    if (signal !== "SIGHUP" || !outlivesTerminal()) process.on(signal, () => process.listenerCount(signal) === 1 && process.exit(code));
  }
}

/** For a session: the signals that end a program. `stop` stops the work that is going on. A second signal does not wait. */
export function watchSignals(stop: () => void): void {
  stopWork = stop;
  let asked = 0;
  const on = (signal: NodeJS.Signals, code: number, why?: string) => process.on(signal, () => {
    if (++asked > 1) process.exit(code);
    void leave(code, why);
  });
  on("SIGINT", 130);
  on("SIGTERM", 143, "Told to stop.");
  if (!outlivesTerminal()) on("SIGHUP", 129);
}
