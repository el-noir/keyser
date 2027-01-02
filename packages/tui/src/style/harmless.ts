// Text that came from somewhere else: what a program printed, what is in a file, what the model wrote. A terminal obeys
// codes in such text. They can empty the screen, hide a line, rename the window or fill the clipboard, so none is passed on.

/** A whole code: one that colours or moves, a longer one with its own ending, or a short one. */
const CODES = /\x1b\[[0-?]*[ -\/]*[@-~]|\x1b[\]P_^X][^\x07\x1b\n]*(?:\x07|\x1b\\)|\x1b[ -\/]*[0-~]|\x9b[0-?]*[ -\/]*[@-~]/g;
/** Single characters that act instead of showing, and those that turn the direction of the text around. */
const ACTING = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;
/** The same, and those that show as nothing at all. */
const UNSEEN = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;
/** In a finished row: the codes the interface itself writes, which are colours, links and the place of the cursor; or something acting. */
const ROW = /\x1b(?:\[[\d;:]*m|\]8;[^\x07\x1b]*(?:\x07|\x1b\\)|_pi:(?:c|\/?fc)\x07)|[\x00-\x08\x0a-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;

/** A line that was written over, such as a progress bar, as it stood in the end. */
const settled = (line: string) => line.slice(line.lastIndexOf("\r", line.trimEnd().length - 1) + 1);

/** What a program printed or the model said, as plain text. */
export function clean(text: string): string {
  const whole = text.includes("\r") ? text.split("\n").map(settled).join("\n") : text;
  return whole.replace(CODES, "").replace(ACTING, "");
}

/** What the person is asked about, or what a call does: nothing is left out, so what would not show is written out, like `\x1b`. */
export function spelled(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(UNSEEN, (c) => {
    const code = c.codePointAt(0)!;
    return code < 0x100 ? `\\x${code.toString(16).padStart(2, "0")}` : code < 0x10000 ? `\\u${code.toString(16).padStart(4, "0")}` : `\\u{${code.toString(16)}}`;
  });
}

/** Whether what a call was given holds anything that `spelled` writes out. */
export const holdsUnseen = (input: Record<string, unknown>): boolean => Object.values(input).some((value) => typeof value === "string" && spelled(value) !== value.replace(/\r\n/g, "\n"));

/** The last stop before the terminal: a row keeps its colours and links, and every other code in it is dropped. */
export const harmlessRow = (row: string): string => row.replace(ROW, (found) => (found.length > 1 ? found : ""));
