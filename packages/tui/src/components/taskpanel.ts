// A small panel above the typing box while the agent works: the files it has changed so far, where it is in its
// plan, the proof gathered, and what the session has used. Everything in it comes from tool calls that finished.
import type { Component } from "@earendil-works/pi-tui";
import { Panel } from "./panel.ts";
import type { ProofMeter } from "./proofmeter.ts";
import { accent, bold, dim, green, red } from "../style/theme.ts";
import { diffLines, todoRows } from "./toolcard.ts";
import { spelled } from "../style/harmless.ts";

export type PanelMode = "auto" | "on" | "off";

interface FileChange {
  added: number;
  removed: number;
  created: boolean;
}

export class TaskPanel implements Component {
  mode: PanelMode = "auto";
  private files = new Map<string, FileChange>();
  private plan: { done: number; total: number; now: string } | undefined;

  constructor(private readonly meter: ProofMeter, private readonly spend: () => string) {}

  reset(): void {
    this.files.clear();
    this.plan = undefined;
  }

  /** Takes one finished tool call with what it was asked to do. */
  saw(name: string, input: Record<string, unknown>, isError: boolean): void {
    if (isError) return;
    if (name === "todo") {
      const rows = todoRows(input.items);
      this.plan = rows.length ? { done: rows.filter((r) => r.mark === "x").length, total: rows.length, now: (rows.find((r) => r.mark === "~") ?? rows.find((r) => r.mark === " "))?.text ?? "" } : undefined;
    }
    if (name !== "edit" && name !== "write") return;
    const path = spelled(String(input.path ?? ""));
    const diff = diffLines(name, input);
    const was = this.files.get(path);
    const added = diff.filter((d) => d.sign === "+").length;
    this.files.set(path, { added: (was?.added ?? 0) + added, removed: (was?.removed ?? 0) + diff.length - added, created: was?.created ?? name === "write" });
  }

  /** Whether there is anything to show yet. */
  get empty(): boolean {
    return !this.files.size && !this.plan;
  }

  invalidate(): void {}

  render(width: number): string[] {
    if (this.mode === "off" || (this.mode === "auto" && (this.empty || width < 64))) return this.meter.render(width);
    const label = (text: string) => dim(text.padEnd(7));
    const box = new Panel(bold("Task"), dim, (inner) => {
      const rows: string[] = [];
      const files = [...this.files].map(([path, f]) => `${f.created ? green("+") : accent("~")} ${path} ${[f.added ? green(`+${f.added}`) : "", f.removed ? red(`-${f.removed}`) : ""].filter(Boolean).join(" ")}`.trimEnd());
      // As many files as fit on two rows, then a count of the rest.
      const room = inner - 8;
      const lines: string[] = [];
      let shown = 0;
      for (const file of files) {
        const plain = file.replace(/\x1b\[[0-9;]*m/g, "").length;
        const last = lines[lines.length - 1];
        const used = last === undefined ? 0 : last.replace(/\x1b\[[0-9;]*m/g, "").length;
        if (last !== undefined && used + 3 + plain <= room) lines[lines.length - 1] = `${last}${dim(" · ")}${file}`;
        else if (lines.length < 2) lines.push(file);
        else break;
        shown++;
      }
      if (shown < files.length) lines[lines.length - 1] += dim(`  and ${files.length - shown} more`);
      lines.forEach((line, i) => rows.push(`${label(i ? "" : "Files")} ${line}`));
      if (!files.length) rows.push(`${label("Files")} ${dim("nothing changed yet")}`);
      if (this.plan) {
        const cells = Math.min(this.plan.total, 12);
        const filled = Math.round((this.plan.done / this.plan.total) * cells);
        rows.push(`${label("Plan")} ${green("━".repeat(filled))}${dim("━".repeat(cells - filled))} ${this.plan.done} of ${this.plan.total}${this.plan.now ? dim(` · ${this.plan.now}`) : ""}`);
      }
      const proof = this.meter.render(inner)[0];
      if (proof) rows.push(`${label("Proof")} ${proof.replace(/^\s*\S+\s+/, "")}`);
      const spend = this.spend();
      if (spend) rows.push(`${label("Used")} ${dim(spend)}`);
      return rows.map((row) => row);
    });
    return box.render(width);
  }
}
