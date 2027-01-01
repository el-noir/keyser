// The screen everything is drawn on. It holds for every row what one careless row would otherwise break for the whole
// program: no row is wider than the window, which would end the program, and no row carries a code the terminal obeys.
import { TuiMainScreen, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { harmlessRow } from "./harmless.ts";

/** Boxes and lists are laid out for at least this many columns. In a narrower window the right side is cut off. */
const NARROWEST = 20;

export class Screen extends TuiMainScreen {
  override render(width: number): readonly string[] {
    return super.render(Math.max(NARROWEST, width));
  }

  protected override resolveFakeCursor(row: string): string {
    return super.resolveFakeCursor(harmlessRow(row));
  }

  protected override prepareTextLine(row: string): string {
    const ready = super.prepareTextLine(row);
    const width = this.terminal.columns;
    return visibleWidth(ready) > width ? truncateToWidth(ready, width, "") : ready;
  }
}
