// Colours and the themes the terminal library's components ask for. The default theme uses only the 16 basic
// colours, so the interface follows whatever palette the user's terminal has, light or dark. The named themes bring
// their own colours and need a terminal that shows full colour.
import type { EditorTheme, MarkdownTheme, SelectListTheme } from "@earendil-works/pi-tui";
import { setTones } from "./motion.ts";
import night from "../../../../themes/night.json" with { type: "json" };
import ember from "../../../../themes/ember.json" with { type: "json" };
import ocean from "../../../../themes/ocean.json" with { type: "json" };
import daylight from "../../../../themes/daylight.json" with { type: "json" };

type Paint = (text: string) => string;
type Rgb = readonly [number, number, number];
const sgr = (on: number, off: number): Paint => (text) => `\x1b[${on}m${text}\x1b[${off}m`;
const rgb = (c: Rgb): Paint => (text) => `\x1b[38;2;${c[0]};${c[1]};${c[2]}m${text}\x1b[39m`;

export const bold = sgr(1, 22);
export const italic = sgr(3, 23);
export const underline = sgr(4, 24);
export const strike = sgr(9, 29);

interface Palette {
  red: Paint;
  green: Paint;
  yellow: Paint;
  blue: Paint;
  cyan: Paint;
  magenta: Paint;
  dim: Paint;
  accent: Paint;
  accent2: Paint;
}

/** The colours of a named theme: quiet text, the two logo tones, and the six signal colours. */
interface Named {
  about: string;
  dim: Rgb;
  accent: Rgb;
  accent2: Rgb;
  red: Rgb;
  green: Rgb;
  yellow: Rgb;
  blue: Rgb;
  cyan: Rgb;
  magenta: Rgb;
}

// The named themes are data in the repository's themes/ folder. They are imported, not read from disk, so they
// travel inside the compiled one-file program. To add one, add its file there and its name here.
const NAMED: Record<string, Named> = Object.fromEntries([night, ember, ocean, daylight].map((t) => [t.name, { about: t.about, ...(t.colours as unknown as Omit<Named, "about">) }]));

export const THEMES: { value: string; description: string }[] = [
  { value: "terminal", description: "your terminal's own colours" },
  ...Object.entries(NAMED).map(([value, t]) => ({ value, description: t.about })),
  { value: "mono", description: "no colour: bold and faint text only" },
];

const fullColour = (env: Record<string, string | undefined> = process.env) => /truecolor|24bit/i.test(env.COLORTERM ?? "") || Boolean(env.WT_SESSION);

function terminalPalette(full: boolean): Palette {
  return {
    red: sgr(31, 39), green: sgr(32, 39), yellow: sgr(33, 39), blue: sgr(34, 39), cyan: sgr(36, 39), magenta: sgr(35, 39), dim: sgr(2, 22),
    // The interface's own colour. Terminals that say they show full colour get it exactly; the rest get their cyan.
    accent: full ? rgb([122, 162, 247]) : sgr(36, 39),
    accent2: full ? rgb([187, 154, 247]) : sgr(35, 39),
  };
}

let palette: Palette = terminalPalette(fullColour());
let current = "terminal";

/**
 * Switches the colours of everything drawn from now on. A named theme on a terminal without full colour falls back
 * to the terminal's own colours. Returns the theme now in force.
 */
export function setTheme(name: string | undefined, env: Record<string, string | undefined> = process.env): string {
  const full = fullColour(env);
  const named = name ? NAMED[name] : undefined;
  if (name === "mono") {
    const plain: Paint = (text) => text;
    palette = { red: bold, green: plain, yellow: bold, blue: plain, cyan: plain, magenta: plain, dim: sgr(2, 22), accent: bold, accent2: plain };
    setTones(undefined);
    return (current = "mono");
  }
  if (named && full) {
    palette = { red: rgb(named.red), green: rgb(named.green), yellow: rgb(named.yellow), blue: rgb(named.blue), cyan: rgb(named.cyan), magenta: rgb(named.magenta), dim: rgb(named.dim), accent: rgb(named.accent), accent2: rgb(named.accent2) };
    setTones({ rest: named.dim, work: named.accent, ok: named.green, bad: named.red });
    return (current = name!);
  }
  palette = terminalPalette(full);
  setTones(undefined);
  return (current = "terminal");
}
export const theme = (): string => current;

export const red: Paint = (text) => palette.red(text);
export const green: Paint = (text) => palette.green(text);
export const yellow: Paint = (text) => palette.yellow(text);
export const blue: Paint = (text) => palette.blue(text);
export const cyan: Paint = (text) => palette.cyan(text);
export const magenta: Paint = (text) => palette.magenta(text);
export const dim: Paint = (text) => palette.dim(text);
export const accent: Paint = (text) => palette.accent(text);
/** A second tone for the logo's fade. */
export const accent2: Paint = (text) => palette.accent2(text);

export const markdownTheme: MarkdownTheme = {
  heading: (text) => bold(cyan(text)),
  link: blue,
  linkUrl: dim,
  code: yellow,
  codeBlock: (text) => text,
  codeBlockBorder: dim,
  quote: dim,
  quoteBorder: dim,
  hr: dim,
  listBullet: cyan,
  bold,
  italic,
  strikethrough: strike,
  underline,
};

export const selectTheme: SelectListTheme = {
  selectedPrefix: cyan,
  selectedText: bold,
  description: dim,
  scrollInfo: dim,
  noMatch: dim,
};

/** What draws the edge of the typing box. The session swaps it while the agent works and when a task ends. */
let edge: Paint = dim;
export const setEdge = (paint: Paint = dim): void => {
  edge = paint;
};
export const editorTheme: EditorTheme = { borderColor: (text) => edge(text), selectList: selectTheme };
