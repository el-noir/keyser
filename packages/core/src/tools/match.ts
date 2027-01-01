// Finds text in a file when the model got every word right and only the space at the edges of lines wrong: tabs for
// spaces, a block copied one level too far to the left, a space left over at the end. The file's own spacing is kept.

const indentOf = (line: string) => /^[ \t]*/.exec(line)![0];

/** Turns the indentation the model used into the file's, learned from the lines both have. */
function converter(pairs: [model: string, file: string][]): ((indent: string) => string | undefined) | undefined {
  const known = new Map<string, string>();
  for (const [model, file] of pairs) {
    // The same indentation standing for two different ones is a different structure, and no matter of spacing.
    if ((known.get(model) ?? file) !== file) return undefined;
    known.set(model, file);
  }
  const all = [...known].sort((a, b) => b[0].length - a[0].length);
  const tabbed = all.find(([model, file]) => /^ +$/.test(model) && /^\t+$/.test(file) && model.length % file.length === 0);
  const step = tabbed && " ".repeat(tabbed[0].length / tabbed[1].length);
  return (indent) => {
    const exact = known.get(indent);
    if (exact !== undefined) return exact;
    const nearest = all.find(([model]) => indent.startsWith(model));
    if (nearest) {
      const rest = indent.slice(nearest[0].length);
      return nearest[1] + (step ? rest.replaceAll(step, "\t") : rest);
    }
    // Less indented than anything known: the whole block sits further in, or further out, by the same space.
    const [model, file] = all.at(-1)!;
    if (file.endsWith(model)) return file.slice(0, file.length - model.length) + indent;
    if (model.endsWith(file) && indent.startsWith(model.slice(0, model.length - file.length))) return indent.slice(model.length - file.length);
    return undefined;
  };
}

/** Where the lines of `old` stand in the text when only their spacing differs, and `next` in the file's spacing. Undefined unless there is exactly one such place. */
export function looseMatch(text: string, old: string, next: string): { start: number; end: number; next: string } | undefined {
  const split = (s: string) => s.replace(/\r?\n$/, "").split(/\r?\n/);
  const wanted = split(old);
  if (!wanted.some((l) => l.trim().length > 2)) return undefined;
  const lines = text.split("\n");
  let found: { at: number; convert: (indent: string) => string | undefined } | undefined;
  for (let at = 0; at + wanted.length <= lines.length; at++) {
    if (!wanted.every((w, i) => w.trim() === lines[at + i]!.trim())) continue;
    const convert = converter(wanted.flatMap((w, i) => (w.trim() ? [[indentOf(w), indentOf(lines[at + i]!)] as [string, string]] : [])));
    if (!convert) continue;
    if (found) return undefined;
    found = { at, convert };
  }
  if (!found) return undefined;
  const start = lines.slice(0, found.at).reduce((n, l) => n + l.length + 1, 0);
  const end = start + lines.slice(found.at, found.at + wanted.length).join("\n").length;
  // Whole lines were meant, so taking them out takes their line breaks along.
  if (next === "") return { start, end: Math.min(text.length, end + 1), next };
  const out: string[] = [];
  for (const line of split(next)) {
    const indent = line.trim() ? found.convert(indentOf(line)) : "";
    if (indent === undefined) return undefined;
    out.push(indent + line.slice(indentOf(line).length));
  }
  return { start, end: text[end - 1] === "\r" ? end - 1 : end, next: out.join(text.includes("\r\n") ? "\r\n" : "\n") };
}
