// The screen everything is drawn on. No row leaves it with a code that the terminal would obey.
import { TuiMainScreen } from "@earendil-works/pi-tui";
import { harmlessRow } from "./harmless.ts";

export class Screen extends TuiMainScreen {
  protected override resolveFakeCursor(row: string): string {
    return super.resolveFakeCursor(harmlessRow(row));
  }
}
