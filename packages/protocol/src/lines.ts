// One JSON value per line, over any stream of text. Nothing here depends on Bun, Node or a browser.

/** Turns arriving pieces of text into whole messages. A line that is not JSON goes to `odd` and is otherwise ignored. */
export function lineReader<T>(use: (message: T) => void, odd: (line: string) => void = () => {}): (chunk: string) => void {
  let rest = "";
  return (chunk) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let message: T;
      try {
        message = JSON.parse(line) as T;
      } catch {
        odd(line);
        continue;
      }
      use(message);
    }
  };
}

export const toLine = (message: unknown): string => JSON.stringify(message) + "\n";
