// Colours and the themes the terminal library's components ask for. Only the 16 basic colours are used, so the
// interface follows whatever palette the user's terminal has, light or dark.
import type { EditorTheme, MarkdownTheme, SelectListTheme } from "@earendil-works/pi-tui";

const sgr = (on: number, off: number) => (text: string) => `\x1b[${on}m${text}\x1b[${off}m`;

export const bold = sgr(1, 22);
export const dim = sgr(2, 22);
export const italic = sgr(3, 23);
export const underline = sgr(4, 24);
export const strike = sgr(9, 29);
export const red = sgr(31, 39);
export const green = sgr(32, 39);
export const yellow = sgr(33, 39);
export const blue = sgr(34, 39);
export const cyan = sgr(36, 39);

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
let edge: (text: string) => string = dim;
export const setEdge = (paint: (text: string) => string = dim): void => {
  edge = paint;
};
export const editorTheme: EditorTheme = { borderColor: (text) => edge(text), selectList: selectTheme };

export const magenta = sgr(35, 39);

/** The interface's own colour. Terminals that say they show full colour get it exactly; the rest get their cyan. */
const fullColour = /truecolor|24bit/i.test(process.env.COLORTERM ?? "") || Boolean(process.env.WT_SESSION);
export const accent = fullColour ? (text: string) => `\x1b[38;2;122;162;247m${text}\x1b[39m` : cyan;
/** A second tone for the logo's fade. */
export const accent2 = fullColour ? (text: string) => `\x1b[38;2;187;154;247m${text}\x1b[39m` : magenta;
