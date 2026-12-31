// The command a person typed at a prompt, read off the screen: the shell itself never says.
import type { IMarker, Terminal } from "@xterm/xterm";

const PROMPT_END = /[>$#%❯]\s*$/;
/** Prompt and command in one, for letters typed before the prompt was drawn. */
const PROMPT_AND_COMMAND = /^\S.*?[>$#%❯]\s?(\S.*)$/;
/** The last letters may still be on their way back from the shell when Enter is pressed. */
const ECHO_MS = 80;

/** What the terminal answers by itself when a program asks where the cursor is or what it can do. Windows asks at the start. */
const OWN_ANSWER = /^\x1b(\[[?>\d;]*[Rcn]|\[[IO]$|[P\]])/;

export function onCommand(term: Terminal, tell: (command: string) => void) {
  let start: { row: IMarker; column: number } | undefined;
  const rowText = (y: number, trim = true) => term.buffer.active.getLine(y)?.translateToString(trim) ?? "";
  /** Whether a row carries on from the one above. PowerShell draws a long line itself, which leaves only the full row above as a sign. */
  const carriesOn = (y: number) => !!rowText(y) && (term.buffer.active.getLine(y)!.isWrapped || rowText(y - 1).length === term.cols);
  /** One line as typed, also where it ran over into the next rows. */
  const lineFrom = (row: number) => {
    let text = rowText(row, !carriesOn(row + 1));
    for (let y = row + 1; carriesOn(y); y++) text += rowText(y, !carriesOn(y + 1));
    return text;
  };
  const commandAt = (row: number, column = 0) => {
    const line = lineFrom(row);
    const command = column && PROMPT_END.test(line.slice(0, column)) ? line.slice(column) : PROMPT_AND_COMMAND.exec(line)?.[1];
    // What stands far to the right is a clock or the like, which some prompts draw.
    return command?.trim().split(/\s{3,}/)[0];
  };
  term.onData((data) => {
    // A full-screen program, such as an editor, has no prompt.
    if (term.buffer.active.type !== "normal" || OWN_ANSWER.test(data)) return;
    if (!start) start = { row: term.registerMarker(0), column: term.buffer.active.cursorX };
    if (data !== "\r") return;
    const from = start;
    start = undefined;
    const { baseY, cursorY } = term.buffer.active;
    setTimeout(() => {
      // A shell that redraws its screen takes the first mark away. Then the line that Enter was pressed on is used.
      let row = baseY + cursorY;
      while (row > 0 && carriesOn(row)) row--;
      const command = (from.row.line >= 0 && commandAt(from.row.line, from.column)) || commandAt(row);
      from.row.dispose();
      if (command) tell(command);
    }, ECHO_MS);
  });
}
