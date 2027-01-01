// Finds text in a file when the model got every word right and only the space at the edges of lines wrong: tabs for
// spaces, a block copied one level too far to the left, a space left over at the end. The file's own spacing is kept.
// Code at a wrong depth is worse than an edit refused, so where the spacing can be read in two ways nothing is changed.

const edges = (line: string) => line.replace(/^[ \t]+|[ \t\r]+$/g, "");
const indentOf = (line: string) => /^[ \t]*/.exec(line)![0];

interface Pair {
  model: string;
  file: string;
}
/** An indentation the model wrote, as the file has it. Undefined where that cannot be told. */
type Reading = (indent: string) => string | undefined;

/** The model left the same piece off every line, or put it before every line. */
function shifted(pairs: Pair[]): Reading | undefined {
  const { model, file } = pairs[0]!;
  const [lost, added] = [file.slice(0, Math.max(0, file.length - model.length)), model.slice(0, Math.max(0, model.length - file.length))];
  const read = (indent: string) => (indent.startsWith(added) ? lost + indent.slice(added.length) : undefined);
  const kinds = new Set(pairs.map((p) => p.model + p.file).join(""));
  if (kinds.size > 1 || pairs.some((p) => read(p.model) !== p.file)) return undefined;
  return (indent) => ([...indent].every((c) => kinds.has(c)) ? read(indent) : undefined);
}

/** The model wrote every level in its own way: two spaces for four, or spaces for a tab. */
function scaled(pairs: Pair[]): Reading | undefined {
  const { model, file } = pairs.find((p) => p.model) ?? { model: "", file: "" };
  const [from, to] = [model[0], file[0]];
  if (!from || !to) return undefined;
  const read = (indent: string) => {
    const width = (indent.length * file.length) / model.length;
    return Number.isInteger(width) && indent === from.repeat(indent.length) ? to.repeat(width) : undefined;
  };
  return pairs.every((p) => read(p.model) === p.file) ? read : undefined;
}

/** Where the lines of `old` stand in the text when only their spacing differs, and `next` in the file's spacing. Undefined unless there is exactly one such place, and one way to read the spacing. */
export function looseMatch(text: string, old: string, next: string): { start: number; end: number; next: string } | undefined {
  const split = (s: string) => s.replace(/\r?\n$/, "").split(/\r?\n/);
  const wanted = split(old);
  if (!wanted.some((l) => edges(l).length > 2)) return undefined;
  const lines = text.split("\n");
  const places: number[] = [];
  for (let at = 0; at + wanted.length <= lines.length; at++) if (wanted.every((w, i) => edges(w) === edges(lines[at + i]!))) places.push(at);
  if (places.length !== 1) return undefined;
  const at = places[0]!;
  const start = lines.slice(0, at).reduce((n, l) => n + l.length + 1, 0);
  const end = start + lines.slice(at, at + wanted.length).join("\n").length;
  // Whole lines were meant, so taking them out takes their line breaks along.
  if (next === "") return { start, end: Math.min(text.length, end + 1), next };

  const pairs = wanted.flatMap((w, i) => (edges(w) ? [{ model: indentOf(w), file: indentOf(lines[at + i]!) }] : []));
  const same = (list: Pair[]) => list.every((p) => p.model === p.file);
  const first = pairs[0]!;
  const keep: Reading = (indent) => indent;
  // Often only the first line lost its indentation, because copying began at its first letter.
  const rest = first.model === "" && first.file !== "" && edges(wanted[0]!) ? pairs.slice(1) : [];
  const other = rest.some((p) => p.model[0] !== p.file[0]);
  const below = !rest.length ? undefined : same(rest) ? keep : other ? scaled(rest) : undefined;
  const ways = below ? [below] : same(pairs) ? [keep] : [shifted(pairs), scaled(pairs)].filter((w) => w !== undefined);
  const results = ways.map((read) => {
    const out = split(next).map((l, i) => {
      const indent = indentOf(l);
      if (!edges(l)) return "";
      // Further down, a line without any could belong at the first line's depth or at none.
      const as = below && !indent ? (i === 0 ? first.file : undefined) : read(indent);
      return as === undefined ? undefined : as + l.slice(indent.length).replace(/\r$/, "");
    });
    return out.includes(undefined) ? undefined : out.join(text.includes("\r\n") ? "\r\n" : "\n");
  });
  const found = results[0];
  if (found === undefined || results.some((r) => r !== found)) return undefined;
  return { start, end: text[end - 1] === "\r" ? end - 1 : end, next: found };
}
