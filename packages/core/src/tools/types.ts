import type { Profile } from "../model/profile.ts";
import type { Sandbox } from "../sandbox/sandbox.ts";
import type { ImagePart, ToolSpec } from "../types.ts";

export interface ToolContext {
  cwd: string;
  profile: Profile;
  /** Where oversized tool output is written. */
  spillDir: string;
  /** Absent means no sandbox. */
  sandbox?: Sandbox;
  /** Called with a file's path just before the write or edit tool changes it. */
  checkpoint?: (path: string) => void;
  /** What each file held when the model last read or wrote it, by path. Kept for the whole conversation. */
  seen?: Map<string, string>;
  signal?: AbortSignal;
}

export interface Tool {
  spec: ToolSpec;
  /** Read-only tools may run in parallel with each other. */
  readOnly: boolean;
  /** Whether the user is asked before a call. Defaults to asking for every tool that is not read-only. */
  asks?: boolean;
  /** Returns the result text, with pictures if any. Throw ToolError for failures the model should see and correct. */
  run(input: Record<string, unknown>, ctx: ToolContext): Promise<string | ToolOutput>;
}

export interface ToolOutput {
  text: string;
  images?: ImagePart[];
}

export class ToolError extends Error {}

/** The work was stopped in the middle. Carries what there is to show for it. */
export class Interrupted extends Error {
  constructor(readonly output: string) {
    super("interrupted");
  }
}
