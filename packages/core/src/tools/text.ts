// What is in a file as text, and back into the file without harm to the rest of it.
import { isUtf8 } from "node:buffer";
import { open, readFile, rm, writeFile } from "node:fs/promises";
import { ToolError } from "./types.ts";

/**
 * How a file keeps its letters. "bytes" is any older way: each byte stands for one letter, so what is not changed goes
 * back just as it was. "mixed" is UTF-8 with a few stray bytes in it, which is held byte by byte for the same reason.
 */
export type Letters = "utf8" | "utf16le" | "bytes" | "mixed";

export const MARK = "\uFEFF";

/** The text in a file, or undefined for one that holds something else. */
export function decode(buf: Buffer): { text: string; letters: Letters } | undefined {
  // Two bytes a letter, announced by a mark at the start. Windows PowerShell writes its files so.
  if (buf[0] === 0xff && buf[1] === 0xfe && buf.length % 2 === 0) return { text: buf.toString("utf16le"), letters: "utf16le" };
  if (buf.subarray(0, 8192).includes(0)) return undefined;
  const text = buf.toString("utf8");
  if (isUtf8(buf)) return { text, letters: "utf8" };
  const count = (letters: RegExp) => text.match(letters)?.length ?? 0;
  return { text: buf.toString("latin1"), letters: count(/[\u0080-\uFFFC]/g) > count(/\uFFFD/g) ? "mixed" : "bytes" };
}

/** A piece of text from the model as it stands in the text of such a file, and the other way round. */
export const inFile = (text: string, letters?: Letters) => (letters === "mixed" ? Buffer.from(text).toString("latin1") : text);
export const toShow = (text: string, letters: Letters) => (letters === "mixed" ? Buffer.from(text, "latin1").toString("utf8") : text);

/** The bytes for a text, or undefined when it holds a letter the file has no way to keep. */
export function encode(text: string, letters: Letters = "utf8"): Buffer | undefined {
  if (letters === "utf8" || letters === "utf16le") return Buffer.from(text, letters);
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 0xff) return undefined;
  return Buffer.from(text, "latin1");
}

/** Replaces what is in a file. When it does not all fit, as on a full disk, what was there before is put back. */
export async function put(path: string, shown: string, data: Buffer): Promise<void> {
  let before: Buffer | undefined;
  try {
    before = await readFile(path).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? undefined : Promise.reject(e)));
    if (!before) {
      await writeFile(path, data).catch(async (e: unknown) => {
        await rm(path, { force: true }).catch(() => {});
        throw e;
      });
      return;
    }
    const was = before;
    const file = await open(path, "r+");
    const fill = async (bytes: Buffer) => {
      for (let at = 0; at < bytes.length; ) at += (await file.write(bytes, at, bytes.length - at, at)).bytesWritten;
      await file.truncate(bytes.length);
    };
    try {
      await fill(data).catch(async (e: unknown) => {
        await fill(was);
        throw e;
      });
    } finally {
      await file.close();
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOSPC" || code === "EDQUOT") throw new ToolError(`The disk is full, so ${shown} was ${before ? "left as it was" : "not written"}. Free some space, or tell the user.`);
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") throw new ToolError(`${shown} may not be written (${code}).`);
    throw e;
  }
}
