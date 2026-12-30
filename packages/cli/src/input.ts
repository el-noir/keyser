// Reading what the user types, one line at a time. Every command shares this one reader, so setup can hand over to a
// session without losing input, and piped input works the same as a terminal.
let buffer = "";
let ended = false;
let started = false;
let raw = false;
const waiters: ((line: string | undefined) => void)[] = [];

function flush(): void {
  while (waiters.length) {
    const at = raw ? buffer.search(/[\r\n\u0003\u0004]/) : buffer.indexOf("\n");
    if (at < 0) {
      if (!ended) return;
      const rest = buffer;
      buffer = "";
      waiters.shift()!(rest || undefined);
      continue;
    }
    // Ctrl+C in hidden input: the terminal is in raw mode, so the interrupt arrives as a character.
    if (raw && buffer[at] === "\u0003") {
      process.stdin.setRawMode?.(false);
      process.stderr.write("\n");
      process.exit(130);
    }
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    waiters.shift()!(line.replace(/\r$/, ""));
  }
}

/** The next line of input, or undefined when input has ended. */
export function readLine(): Promise<string | undefined> {
  if (!started) {
    started = true;
    process.stdin.on("data", (chunk) => { buffer += String(chunk); flush(); });
    process.stdin.on("end", () => { ended = true; flush(); });
  }
  // An arrow-key list leaves the input paused when it closes. Paused input reads nothing, and with nothing left to wait
  // for the program would end without a word.
  if (!ended) process.stdin.resume();
  return new Promise((resolve) => { waiters.push(resolve); flush(); });
}

export const interactive = () => Boolean(process.stdin.isTTY);

/** Asks a question on stderr and returns the trimmed answer. Undefined when input has ended. */
export async function ask(question: string): Promise<string | undefined> {
  process.stderr.write(question);
  return (await readLine())?.trim();
}

/** Like `ask`, but what is typed is not shown. Piped input is read as it is. */
export async function askHidden(question: string): Promise<string | undefined> {
  if (!interactive()) return (await readLine())?.trim();
  process.stderr.write(question);
  process.stdin.setRawMode(true);
  raw = true;
  try {
    const line = await readLine();
    if (line === undefined) return undefined;
    // Apply backspaces, since the terminal did not.
    let out = "";
    // A terminal's late answer to a query from an arrow-key list is not part of what was typed.
    for (const ch of line.replace(/\u001b\[[0-9;?<>=]*[@-~]/g, "")) out = ch === "\u007f" || ch === "\b" ? out.slice(0, -1) : out + ch;
    return out.trim();
  } finally {
    raw = false;
    process.stdin.setRawMode(false);
    process.stderr.write("\n");
  }
}

/** Asks the user to pick from a numbered list. Accepts the number or the text itself. Enter takes the first. */
export async function choose(question: string, options: string[]): Promise<string | undefined> {
  for (;;) {
    const answer = await ask(question);
    if (answer === undefined) return undefined;
    if (!answer) return options[0];
    const n = Number(answer);
    if (Number.isInteger(n) && n >= 1 && n <= options.length) return options[n - 1];
    if (!/^\d+$/.test(answer)) return answer;
    process.stderr.write(`Pick a number from 1 to ${options.length}, or type a name.\n`);
  }
}
