// Output capping. A tool result over the cap keeps its head and tail; the full text spills to a file the model can read or search.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

let counter = 0;

export function spillPath(spillDir: string, label: string): string {
  mkdirSync(spillDir, { recursive: true });
  return join(spillDir, `${String(++counter).padStart(4, "0")}-${label.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}.txt`);
}

export function headTail(text: string, cap: number): { head: string; tail: string; omitted: number } {
  const half = Math.floor(cap / 2);
  // Cut on line boundaries where one is close, so the model never sees half a line presented as whole.
  let headEnd = text.lastIndexOf("\n", half);
  if (headEnd < half * 0.5) headEnd = half;
  let tailStart = text.indexOf("\n", text.length - half);
  if (tailStart < 0 || tailStart > text.length - half * 0.5) tailStart = text.length - half;
  return { head: text.slice(0, headEnd), tail: text.slice(tailStart), omitted: tailStart - headEnd };
}

export function capOutput(text: string, cap: number, spillDir: string, label: string): string {
  if (text.length <= cap) return text;
  const path = spillPath(spillDir, label);
  writeFileSync(path, text);
  const { head, tail, omitted } = headTail(text, cap);
  return `${head}\n\n[... ${omitted} characters omitted. Full output: ${path} (use read with offset, or search) ...]\n${tail}`;
}
