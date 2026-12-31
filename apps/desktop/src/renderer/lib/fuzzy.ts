// Finds files from a few letters of their path.

/** Higher is better. Undefined when the letters are not all there, in order. */
export function score(path: string, query: string): number | undefined {
  const [p, q] = [path.toLowerCase(), query.toLowerCase().replaceAll("\\", "/")];
  if (!q) return 0;
  const name = p.lastIndexOf("/") + 1;
  const whole = p.indexOf(q, name);
  if (whole >= 0) return 1000 - (whole - name) * 5 - path.length / 10;
  const part = p.indexOf(q);
  if (part >= 0) return 500 - path.length / 10;
  let at = 0;
  let points = 0;
  for (const letter of q) {
    const next = p.indexOf(letter, at);
    if (next < 0) return undefined;
    // Letters that follow each other, or start a word, are what people type.
    points += next === at ? 6 : /[/._-]/.test(p[next - 1] ?? "/") ? 8 : 0;
    at = next + 1;
  }
  return points - path.length / 10;
}

export function find(paths: string[], query: string, most = 50): string[] {
  return paths.map((path) => ({ path, points: score(path, query) })).filter((r): r is { path: string; points: number } => r.points !== undefined)
    .sort((a, b) => b.points - a.points || a.path.localeCompare(b.path)).slice(0, most).map((r) => r.path);
}
