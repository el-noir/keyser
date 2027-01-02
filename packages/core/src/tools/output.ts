// Output capping. A tool result over the cap keeps its head and tail; the full text spills to a file the model can read or search.
import { closeSync, mkdirSync, openSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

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

const note = (omitted: number, kept?: string) => `\n\n[... ${omitted} characters omitted.${kept ? ` ${kept} (use read with offset, or search)` : ""} ...]\n`;

export function capOutput(text: string, cap: number, spillDir: string, label: string): string {
  if (text.length <= cap) return text;
  const { head, tail, omitted } = headTail(text, cap);
  let kept: string | undefined;
  try {
    const path = spillPath(spillDir, label);
    writeFileSync(path, text);
    kept = `Full output: ${path}`;
  } catch {
    // A full disk costs the middle of the output, not the whole of it.
  }
  return head + note(omitted, kept) + tail;
}

/** The most of one command's output that goes to a file. One that never stops printing fills a disk within a minute. */
const SPILL_LIMIT = 100 * 1024 * 1024;

/** What a running command prints: the start and the end in memory, the whole in a file once it is over the cap. */
export class Output {
  private head = "";
  private tail = "";
  private total = 0;
  private half: number;
  private file: { path: string; fd: number; size: number; full?: boolean } | undefined;
  private decoders: StringDecoder[] = [];

  /** Without a folder, output over the cap is dropped instead of written to a file. */
  constructor(private cap: number, private spillDir?: string) {
    this.half = Math.floor(cap / 2);
  }

  /** Takes what one of the command's two streams prints. A letter can arrive in two pieces, so each stream keeps its own place. */
  from(): (chunk: Buffer) => void {
    const decoder = new StringDecoder("utf8");
    this.decoders.push(decoder);
    return (chunk) => this.add(decoder.write(chunk));
  }

  private add(text: string): void {
    this.total += text.length;
    // Written at once, so the file is complete the moment the result names it.
    if (!this.file && this.spillDir && this.total > this.cap) this.keep(this.head + this.tail);
    if (this.file) this.keep(text);
    const room = this.half - this.head.length;
    if (room > 0) this.head += text.slice(0, room);
    this.tail += room > 0 ? text.slice(room) : text;
    if (this.tail.length > this.half * 2) this.tail = this.tail.slice(-this.half);
  }

  private keep(text: string): void {
    if (this.file?.full) return;
    try {
      if (!this.file) {
        const path = spillPath(this.spillDir!, "bash");
        this.file = { path, fd: openSync(path, "w"), size: 0 };
      }
      const bytes = Buffer.from(text);
      const fits = bytes.subarray(0, SPILL_LIMIT - this.file.size);
      this.file.size += writeSync(this.file.fd, fits);
      if (fits.length < bytes.length) this.file.full = true;
    } catch {
      // The disk is full or the folder is gone. The command goes on, and its start and end are still told.
      if (this.file) this.file.full = true;
      else this.spillDir = undefined;
    }
  }

  /** What to show, once nothing more comes. */
  end(): string {
    for (const d of this.decoders) this.add(d.end());
    if (this.file) closeSync(this.file.fd);
    const tail = this.tail.slice(-this.half);
    const omitted = this.total - this.head.length - tail.length;
    if (omitted <= 0) return this.head + this.tail;
    const { path, size, full } = this.file ?? {};
    return this.head + note(omitted, !size ? undefined : full ? `The first ${Math.max(1, Math.round(size / 1024 / 1024))} MB: ${path}` : `Full output: ${path}`) + tail;
  }
}
