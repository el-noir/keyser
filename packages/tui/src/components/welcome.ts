// The card at the top of a session: what is in use on the left, how to start on the right.
import { visibleWidth } from "@earendil-works/pi-tui";
import { Panel, pad } from "./panel.ts";
import { arrived } from "../style/motion.ts";
import { accent, accent2, bold, dim } from "../style/theme.ts";

export interface WelcomeFacts {
  version: string;
  model: string;
  folder: string;
  branch: string | undefined;
  /** How the agent is held back, in a few words. */
  safety: string;
}

/** How long the card takes to arrive when motion is on. */
export const WELCOME_MS = 700;

// A K made of a cursor bar and a prompt chevron, like the logo. The bar stands first and the chevron slides in.
function logo(shown: number): string[] {
  const chevron = ["  ▄█▀", "▄█▀  ", "▀█▄  ", "  ▀█▄"];
  const slide = " ".repeat(Math.round((1 - Math.min(1, shown / 0.6)) * 6));
  return chevron.map((row) => `${accent("██")} ${slide}${shown < 0.1 ? "" : accent2(row)}`);
}

const TIPS: [string, string][] = [
  ["fix the failing test", "say what you want in plain words"],
  ["@", "point at a file"],
  ["/model", "choose the model from a list"],
  ["/effort", "choose how hard it thinks"],
  ["/settings", "see and change every setting"],
  ["/", "see every other command"],
  ["shift+tab", "change how often it asks first"],
  ["esc", "stop it mid-task and correct it"],
];

export function welcome(facts: WelcomeFacts, born: number = 0): Panel {
  return new Panel(`${bold("keyser")} ${dim(facts.version)}`, dim, (width) => {
    const fact = (label: string, value: string) => `${dim(label.padEnd(8))}${value}`;
    // The tips arrive one after another, top to bottom. The card keeps its full size throughout.
    const shown = arrived(born, WELCOME_MS);
    const tipsShown = Math.ceil(shown * TIPS.length);
    const left = [
      "",
      ...logo(shown),
      "",
      fact("model", bold(facts.model)),
      fact("folder", facts.folder + (facts.branch ? dim(` on ${facts.branch}`) : "")),
      fact("safety", facts.safety),
      "",
    ];
    const keyWidth = Math.max(...TIPS.map(([key]) => key.length));
    const right = ["", bold("Try this"), "", ...TIPS.map(([key, what], i) => (i < tipsShown ? `${accent(key.padEnd(keyWidth))}  ${dim(what)}` : " ".repeat(keyWidth + 2 + what.length))), ""];
    const leftWidth = Math.max(...left.map((row) => visibleWidth(row))) + 3;
    const rightWidth = Math.max(...right.map((row) => visibleWidth(row)));
    // Side by side when both fit, otherwise one under the other.
    if (leftWidth + 2 + rightWidth > width) return [...left, ...right.slice(1)];
    const rows = Math.max(left.length, right.length);
    return Array.from({ length: rows }, (_, i) => `${pad(left[i] ?? "", leftWidth)}${dim("│")} ${right[i] ?? ""}`);
  });
}
