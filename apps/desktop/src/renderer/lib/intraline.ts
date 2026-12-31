// Marks the part of a changed line that really changed.
export interface Marked {
  sign: "+" | "-" | " ";
  text: string;
  /** Start and end of the changed part, when only part of the line did. */
  mark?: [number, number];
}

function between(a: string, b: string): [number, number, number] | undefined {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  // Two lines with little in common are simply different lines.
  const same = a.slice(0, start).trim().length + a.slice(a.length - end).trim().length;
  return same * 2 < Math.min(a.trim().length, b.trim().length) ? undefined : [start, a.length - end, b.length - end];
}

/** Pairs each removed line with the line added in its place. */
export function markChanges<T extends Marked>(rows: T[]): T[] {
  const out = [...rows];
  for (let i = 0; i < out.length; ) {
    let middle = i;
    while (out[middle]?.sign === "-") middle++;
    let end = middle;
    while (out[end]?.sign === "+") end++;
    if (middle > i && end - middle === middle - i) {
      for (let k = 0; k < middle - i; k++) {
        const [a, b] = [out[i + k]!, out[middle + k]!];
        const found = between(a.text, b.text);
        if (!found) continue;
        const [start, endA, endB] = found;
        if (endA > start) out[i + k] = { ...a, mark: [start, endA] };
        if (endB > start) out[middle + k] = { ...b, mark: [start, endB] };
      }
    }
    i = Math.max(end, i + 1);
  }
  return out;
}
