// One arrow-key question outside a session, for first-time setup. The list is drawn in place and removed afterwards,
// leaving a single line that records the answer.
import { ProcessTerminal, SelectList, Text, TuiMainScreen, matchesKey } from "@earendil-works/pi-tui";
import { accent, accent2, bold, dim, green, selectTheme } from "./theme.ts";

export interface Choice {
  value: string;
  label: string;
  description?: string;
}

/** Asks one question. Typing narrows the list. Resolves with the chosen value, or undefined when the user backs out. */
export function pickOne(step: string, question: string, choices: Choice[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    const tui = new TuiMainScreen(new ProcessTerminal());
    const rows = Math.min(12, choices.length);
    // Typing matches anywhere in a row, so "claude" finds the provider listed as "anthropic (Claude)".
    const matching = () => choices.filter((c) => `${c.label} ${c.description ?? ""}`.toLowerCase().includes(filter.toLowerCase()));
    const build = () => {
      const next = new SelectList(matching(), rows, selectTheme, { minPrimaryColumnWidth: 22, maxPrimaryColumnWidth: 48 });
      next.onSelect = (item) => done(item);
      next.onCancel = () => done(undefined);
      return next;
    };
    const typed = new Text("", 1, 0);
    let filter = "";
    const hint = () => typed.setText(dim(filter ? `matching "${filter}" · backspace clears` : "↑↓ to move · type to narrow · enter to choose · esc to stop"));
    const done = (choice: Choice | undefined) => {
      // Wipe the list first, so only the answer line stays on screen.
      for (const child of [...tui.children]) tui.removeChild(child);
      tui.renderNow();
      tui.stop();
      if (choice) process.stderr.write(` ${green("✓")} ${dim(step.padEnd(10))}${bold(choice.label)}\n`);
      resolve(choice?.value);
    };
    let list = build();
    tui.addInputListener((data) => {
      if (matchesKey(data, "ctrl+c")) {
        done(undefined);
        return { consume: true };
      }
      const erase = matchesKey(data, "backspace");
      if (erase || (data.length === 1 && data >= " " && data !== "\x7f")) {
        filter = erase ? filter.slice(0, -1) : filter + data;
        const next = build();
        tui.removeChild(list);
        tui.removeChild(typed);
        tui.addChild(next);
        tui.addChild(typed);
        tui.setFocus(next);
        list = next;
        hint();
        tui.requestRender();
        return { consume: true };
      }
      return undefined;
    });
    hint();
    tui.addChild(new Text(`${accent(step)}  ${bold(question)}`, 1, 1));
    tui.addChild(list);
    tui.addChild(typed);
    tui.setFocus(list);
    tui.start();
  });
}

/** The few lines above the first setup question. */
export function setupBanner(): string {
  return `\n ${accent("█")}${accent2("▄▀")}   ${bold("Welcome to keyser")}\n ${accent("█")}${accent2("▀▄")}   ${dim("Three quick choices and you are working.")}\n\n`;
}

/** A finished setup step, in the same shape as an answered question. */
export const stepDone = (step: string, text: string) => ` ${green("✓")} ${dim(step.padEnd(10))}${text}\n`;

/** A saved time as the user's own clock shows it, such as "2026-03-09 14:05". Saved times are UTC, which reads hours off for most people. */
export function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace("T", " ");
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
