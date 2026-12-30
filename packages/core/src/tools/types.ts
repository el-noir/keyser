import type { Profile } from "../profile.ts";
import type { Sandbox } from "../sandbox.ts";
import type { ToolSpec } from "../types.ts";

export interface ToolContext {
  cwd: string;
  profile: Profile;
  /** Where oversized tool output is written. */
  spillDir: string;
  /** Absent means no sandbox. */
  sandbox?: Sandbox;
  /** Called with a file's path just before the write or edit tool changes it. */
  checkpoint?: (path: string) => void;
  signal?: AbortSignal;
}

export interface Tool {
  spec: ToolSpec;
  /** Read-only tools may run in parallel with each other. */
  readOnly: boolean;
  /** Returns the result text. Throw ToolError for failures the model should see and correct. */
  run(input: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}

export class ToolError extends Error {}
