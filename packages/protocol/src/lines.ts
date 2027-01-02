// One JSON value per line, over any stream of text. Nothing here depends on Bun, Node or a browser.

/** The longest line that is taken for a message, in characters. Past it the other side is printing something else, and keeping it would only fill the memory. */
const MAX_LINE = 256 * 1024 * 1024;

/**
 * Turns arriving pieces of text into whole messages. A line that is not a message goes to `odd` and is otherwise
 * ignored, and so does one that `use` could not work with: whatever one line does, the lines after it are still read.
 */
export function lineReader<T>(use: (message: T) => void, odd: (line: string) => void = () => {}, most = MAX_LINE): (chunk: string) => void {
  // The pieces of a line that has not ended yet. Kept apart and joined once, because a long line arrives in very many.
  let pieces: string[] = [];
  let size = 0;
  let tooLong = false;
  const whole = (line: string) => {
    if (!line.trim()) return;
    let message: T;
    try {
      message = JSON.parse(line) as T;
    } catch {
      return odd(line);
    }
    if (typeof message !== "object" || message === null) return odd(line);
    try {
      use(message);
    } catch (e) {
      odd(`${e instanceof Error ? e.message : String(e)}, in: ${line.slice(0, 200)}`);
    }
  };
  return (chunk) => {
    let from = 0;
    for (let end = chunk.indexOf("\n"); end >= 0; end = chunk.indexOf("\n", from)) {
      const last = chunk.slice(from, end);
      from = end + 1;
      if (tooLong) odd("A line far too long to be a message was left out.");
      else whole(pieces.length ? pieces.join("") + last : last);
      pieces = [];
      size = 0;
      tooLong = false;
    }
    if (from >= chunk.length || tooLong) return;
    size += chunk.length - from;
    if (size > most) {
      tooLong = true;
      pieces = [];
    } else pieces.push(from ? chunk.slice(from) : chunk);
  };
}

export const toLine = (message: unknown): string => JSON.stringify(message) + "\n";
