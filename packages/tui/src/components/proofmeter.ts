// The three things a proved fix needs, lit as they are seen during a task: a command that failed before any change,
// a change, and a command that passed after it. It is built from what the tools returned, never from what the model
// says, and it is the same evidence the receipt reports at the end.
import type { Component } from "@earendil-works/pi-tui";
import { arrived, motion } from "../style/motion.ts";
import { bold, dim, green, red, yellow } from "../style/theme.ts";

const CHANGES = new Set(["write", "edit"]);

export class ProofMeter implements Component {
  private failedAt = 0;
  private changedAt = 0;
  private passedAt = 0;
  private brokeAt = 0;

  reset(): void {
    this.failedAt = this.changedAt = this.passedAt = this.brokeAt = 0;
  }

  /** Takes one finished tool call. */
  saw(name: string, isError: boolean, now: number = Date.now()): void {
    if (CHANGES.has(name) && !isError) {
      this.changedAt = now;
      // A change after a pass means the pass no longer speaks for the code.
      this.passedAt = this.brokeAt = 0;
    } else if (name === "bash") {
      if (isError && !this.changedAt) this.failedAt ||= now;
      else if (isError) {
        this.passedAt = 0;
        this.brokeAt = now;
      } else if (this.changedAt) {
        this.passedAt = now;
        this.brokeAt = 0;
      }
    }
  }

  get state(): { failedFirst: boolean; changed: boolean; passes: boolean; failing: boolean } {
    return { failedFirst: this.failedAt > 0, changed: this.changedAt > 0, passes: this.passedAt > 0, failing: this.brokeAt > 0 };
  }

  invalidate(): void {}

  render(_width: number): string[] {
    if (!this.failedAt && !this.changedAt) return [];
    // A stage that has just been reached is bold for a moment, so the eye catches it.
    const stage = (at: number, label: string, colour: (text: string) => string) => {
      if (!at) return dim(`◇ ${label}`);
      const lit = colour(`◆ ${label}`);
      return motion() && arrived(at, 600) < 1 ? bold(lit) : lit;
    };
    const last = this.brokeAt ? stage(this.brokeAt, "fails after the change", red) : stage(this.passedAt, "passes after", green);
    return [`   ${dim("proof")}  ${stage(this.failedAt, "failed first", yellow)} ${dim("─")} ${stage(this.changedAt, "changed", green)} ${dim("─")} ${last}`];
  }
}
