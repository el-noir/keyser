// The command a person typed at a prompt, read off the screen: the shell itself never says.
import type { IMarker, Terminal } from "@xterm/xterm";

const PROMPT_END = /[>$#%❯]\s*$/;
/** Prompt and command in one, for letters typed before the prompt was drawn. */
const PROMPT_AND_COMMAND = /^\S.*?[>$#%❯]\s?(\S.*)$/;
/** The last letters may still be on their way back from the shell when Enter is pressed. */
const ECHO_MS = 80;

export function onCommand(term: Terminal, tell: (command: string) => void) {
  let start: { row: IMarker; column: number } | undefined;
  /** One line as typed, also where it ran over into the next rows. */
  const lineFrom = (row: number) => {
    const buffer = term.buffer.active;
    let text = "";
    for (let y = row; y === row || buffer.getLine(y)?.isWrapped; y++) text += buffer.getLine(y)?.translateToString(!buffer.getLine(y + 1)?.isWrapped) ?? "";
    return text;
  };
  const read = ({ row, column }: NonNullable<typeof start>) => {
    if (row.line < 0) return;
    const line = lineFrom(row.line);
    const command = PROMPT_END.test(line.slice(0, column)) ? line.slice(column) : PROMPT_AND_COMMAND.exec(line)?.[1];
    // What stands far to the right is a clock or the like, which some prompts draw.
    const typed = command?.trim().split(/\s{3,}/)[0];
    if (typed) tell(typed);
  };
  term.onData((data) => {
    // A full-screen program, such as an editor, has no prompt.
    if (term.buffer.active.type !== "normal") return;
    if (!start) start = { row: term.registerMarker(0), column: term.buffer.active.cursorX };
    if (data !== "\r") return;
    const from = start;
    start = undefined;
    setTimeout(() => {
      read(from);
      from.row.dispose();
    }, ECHO_MS);
  });
}
