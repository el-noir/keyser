// Colours short pieces of code with the editor's own rules, so code looks the same everywhere.
import { useEffect, useState } from "react";

/** One piece of safe HTML per line, or undefined until it is ready. The editor escapes the code itself. */
export function useHighlight(text: string, path: string): string[] | undefined {
  const [found, setFound] = useState<{ text: string; lines: string[] }>();
  useEffect(() => {
    let current = true;
    void import("./monaco.ts").then(async ({ monaco, languageOf }) => {
      const html = await monaco.editor.colorize(text, languageOf(path), { tabSize: 2 });
      if (current) setFound({ text, lines: html.split("<br/>") });
    });
    return () => void (current = false);
  }, [text, path]);
  return found?.text === text ? found.lines : undefined;
}
