// The record of a session, kept where it can be. Work never stops because its record cannot be written.
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import { FileTrace, type Summary, type Trace } from "@agent-harness/core/trace.ts";

/** A folder of keyser's own for what a session needs while it runs, or one in the temp folder where that cannot be written. */
export function workFolder(...path: string[]): string {
  const dir = join(homeDir(), ...path);
  try {
    mkdirSync(dir, { recursive: true });
    return dir;
  } catch {
    return join(tmpdir(), `keyser-${process.pid}`, ...path);
  }
}

/** A new folder for a session's record, its command output and its job logs. */
export const newTraceDir = () => workFolder("traces", new Date().toISOString().replace(/[:.]/g, "-"));

/** A record that is given up line by line, and not with an error, when the disk is full. `lost` is told the first time. */
export class SessionTrace implements Trace {
  private file: FileTrace;
  private told = false;

  constructor(dir: string, private lost: (why: string) => void) {
    this.file = new FileTrace(dir);
  }

  private attempt(write: () => void): void {
    try {
      write();
    } catch (e) {
      if (!this.told) this.lost(e instanceof Error ? e.message : String(e));
      this.told = true;
    }
  }

  event(type: string, data: Record<string, unknown>): void {
    this.attempt(() => this.file.event(type, data));
  }

  summary(summary: Summary): void {
    this.attempt(() => this.file.summary(summary));
  }
}
