// One arrow-key question outside a session, for first-time setup. The list is drawn in place and removed afterwards,
// leaving a single line that records the answer.
import { ProcessTerminal, SelectList, Text, TuiMainScreen, matchesKey } from "@earendil-works/pi-tui";
import { accent, bold, dim, green, selectTheme } from "./theme.ts";

export interface Choice {
  value: string;
  label: string;
  description?: string;
}

/** Asks one question. Typing narrows the list. Resolves with the chosen value, or undefined when the user backs out. */
export function pickOne(step: string, question: string, choices: Choice[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    const tui = new TuiMainScreen(new ProcessTerminal());
    const list = new SelectList(choices, Math.min(12, choices.length), selectTheme, { minPrimaryColumnWidth: 22, maxPrimaryColumnWidth: 48 });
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
    list.onSelect = done;
    list.onCancel = () => done(undefined);
    tui.addInputListener((data) => {
      if (matchesKey(data, "ctrl+c")) {
        done(undefined);
        return { consume: true };
      }
      const erase = matchesKey(data, "backspace");
      if (erase || (data.length === 1 && data >= " " && data !== "\x7f")) {
        filter = erase ? filter.slice(0, -1) : filter + data;
        list.setFilter(filter);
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
  return `\n ${accent("▄▀█")} ${accent("█ █")}   ${bold("Welcome to ah")}\n ${accent("█▀█")} ${accent("█▀█")}   ${dim("Three quick choices and you are working.")}\n\n`;
}

/** A finished setup step, in the same shape as an answered question. */
export const stepDone = (step: string, text: string) => ` ${green("✓")} ${dim(step.padEnd(10))}${text}\n`;
