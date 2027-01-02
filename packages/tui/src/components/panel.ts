// A rounded box with a title in its top edge. The welcome card and the permission question are drawn with it.
import { truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";

/** Pads a styled string with spaces up to `width` columns. */
export const pad = (text: string, width: number) => text + " ".repeat(Math.max(0, width - visibleWidth(text)));

/** Puts `left` and `right` at the two ends of a row, dropping `right` when there is no room for both. */
export function spread(left: string, right: string, width: number): string {
  const gap = width - visibleWidth(left) - visibleWidth(right);
  return gap >= 2 ? left + " ".repeat(gap) + right : truncateToWidth(left, width);
}

export class Panel implements Component {
  /** Rows of text, already styled. Long rows wrap. */
  constructor(private title: string, private colour: (text: string) => string, private rows: (width: number) => string[], private maxWidth = 100) {}

  invalidate(): void {}

  render(width: number): string[] {
    const outer = Math.max(20, Math.min(width - 2, this.maxWidth));
    const inner = outer - 4;
    const c = this.colour;
    const title = this.title ? ` ${this.title} ` : "";
    const top = c("╭─") + title + c("─".repeat(Math.max(0, outer - 3 - visibleWidth(title))) + "╮");
    const body = this.rows(inner).flatMap((row) => (row.includes("\n") || visibleWidth(row) > inner ? wrapTextWithAnsi(row, inner) : [row]));
    return [` ${top}`, ...body.map((row) => ` ${c("│")} ${pad(row, inner)} ${c("│")}`), ` ${c("╰" + "─".repeat(outer - 2) + "╯")}`];
  }
}
