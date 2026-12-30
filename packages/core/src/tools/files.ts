// read, write and edit.
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { canWrite } from "../sandbox/sandbox.ts";
import { ToolError, type Tool, type ToolContext, type ToolOutput } from "./types.ts";

const MAX_READ_LINES = 2000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

export const abs = (cwd: string, path: string) => (isAbsolute(path) ? path : resolve(cwd, path));

function guardWrite(ctx: ToolContext, path: string, shown: string): void {
  if (ctx.sandbox && !canWrite(ctx.sandbox, path)) {
    throw new ToolError(`${shown} is outside the sandbox. Files can only be written inside the working directory (${ctx.cwd}) and the temp directory.`);
  }
}

async function loadText(path: string, shown: string): Promise<string> {
  let info;
  try {
    info = await stat(path);
  } catch {
    throw new ToolError(`File not found: ${shown}`);
  }
  if (info.isDirectory()) throw new ToolError(`${shown} is a directory. Use search with mode "files" to list it.`);
  if (info.size > MAX_FILE_BYTES) throw new ToolError(`${shown} is ${info.size} bytes, too large to load. Use search, or bash with head/tail/sed.`);
  const buf = await readFile(path);
  if (buf.subarray(0, 8192).includes(0)) throw new ToolError(`${shown} is a binary file.`);
  return buf.toString("utf8");
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** The picture formats models accept, told apart by their first bytes, since a file's name can be wrong. */
export function imageMime(buf: Uint8Array): string | undefined {
  const starts = (...bytes: number[]) => bytes.every((b, i) => buf[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0x52, 0x49, 0x46, 0x46) && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return "image/webp";
  return undefined;
}

/** A picture file as something the model can look at, or undefined when the file is not a picture. */
async function loadImage(path: string, shown: string): Promise<ToolOutput | undefined> {
  if (!/\.(png|jpe?g|gif|webp)$/i.test(path)) return undefined;
  const buf = await readFile(path).catch(() => undefined);
  const mime = buf && imageMime(buf);
  if (!buf || !mime) return undefined;
  if (buf.length > MAX_IMAGE_BYTES) throw new ToolError(`${shown} is a ${Math.round(buf.length / 1024)} KB picture, over the ${MAX_IMAGE_BYTES / 1024 / 1024} MB limit. Shrink it first, for example with a bash image tool.`);
  return { text: `${shown}: ${mime.slice(6).toUpperCase()} picture, ${Math.max(1, Math.round(buf.length / 1024))} KB.`, images: [{ mime, data: buf.toString("base64") }] };
}

export const readTool: Tool = {
  readOnly: true,
  spec: {
    name: "read",
    description: `Read a text file, or look at a picture (PNG, JPEG, GIF, WebP). Text returns up to ${MAX_READ_LINES} lines from offset (1-based line number).`,
    schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, absolute or relative to the working directory" },
        offset: { type: "integer", description: "First line to return, default 1" },
        limit: { type: "integer", description: "Maximum lines to return" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  async run(input, ctx) {
    const shown = String(input.path);
    const image = await loadImage(abs(ctx.cwd, shown), shown);
    if (image) return image;
    const text = await loadText(abs(ctx.cwd, shown), shown);
    if (text === "") return "(empty file)";
    // Windows line endings are hidden from the model; edit puts them back.
    const lines = text.split(/\r?\n/);
    if (lines[lines.length - 1] === "") lines.pop();
    const offset = Math.max(1, Number(input.offset ?? 1));
    const limit = Math.min(MAX_READ_LINES, Math.max(1, Number(input.limit ?? MAX_READ_LINES)));
    if (offset > lines.length) throw new ToolError(`${shown} has ${lines.length} lines; offset ${offset} is past the end.`);
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    const end = offset - 1 + slice.length;
    const more = end < lines.length ? `\n[lines ${offset}-${end} of ${lines.length}. Read more with offset=${end + 1}.]` : "";
    return slice.join("\n") + more;
  },
};

export const writeTool: Tool = {
  readOnly: false,
  spec: {
    name: "write",
    description: "Create a file or replace its whole content. Creates parent directories. Prefer edit for changes to an existing file.",
    schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path" },
        content: { type: "string", description: "The full file content" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  async run(input, ctx) {
    const path = abs(ctx.cwd, String(input.path));
    let content = String(input.content);
    guardWrite(ctx, path, String(input.path));
    // Replacing a file that has Windows line endings keeps them, so the diff shows only what changed.
    const before = content.includes("\r") ? "" : await readFile(path, "utf8").catch(() => "");
    if (before.includes("\r\n")) content = content.replaceAll("\n", "\r\n");
    ctx.checkpoint?.(path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
    return `Wrote ${input.path} (${content.split("\n").length} lines).`;
  },
};

/** Where a failed match probably went wrong, so the model can fix the call instead of guessing. */
function nearMissHint(text: string, old: string): string {
  const squash = (s: string) => s.replace(/\s+/g, " ").trim();
  if (squash(text).includes(squash(old))) return " The text exists with different whitespace or line breaks. Copy it exactly from a fresh read.";
  const first = old.split("\n").map((l) => l.trim()).find((l) => l.length > 8);
  if (first) {
    const idx = text.split("\n").findIndex((l) => l.includes(first));
    if (idx >= 0) return ` Its first line appears at line ${idx + 1}, but the lines after it differ. Read around there and retry.`;
  }
  return " Read the file again; it may have changed.";
}

export const editTool: Tool = {
  readOnly: false,
  spec: {
    name: "edit",
    description: "Replace exact text in a file. `old` must match the file exactly, including whitespace, and match once unless `all` is true.",
    schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path" },
        old: { type: "string", description: "Exact text to replace" },
        new: { type: "string", description: "Replacement text" },
        all: { type: "boolean", description: "Replace every occurrence, default false" },
      },
      required: ["path", "old", "new"],
      additionalProperties: false,
    },
  },
  async run(input, ctx) {
    const shown = String(input.path);
    const path = abs(ctx.cwd, shown);
    let old = String(input.old);
    let next = String(input.new);
    if (old === "") throw new ToolError("`old` is empty. Use write to create a file.");
    if (old === next) throw new ToolError("`old` and `new` are the same; nothing to change.");
    guardWrite(ctx, path, shown);
    const text = await loadText(path, shown);
    // A file with Windows line endings keeps them: read shows it without \r, so the model's text has none.
    if (text.includes("\r\n") && !old.includes("\r")) {
      old = old.replaceAll("\n", "\r\n");
      next = next.replace(/\r?\n/g, "\r\n");
    }
    const count = text.split(old).length - 1;
    if (count === 0) throw new ToolError(`\`old\` was not found in ${shown}.${nearMissHint(text, old)}`);
    if (count > 1 && input.all !== true) {
      throw new ToolError(`\`old\` matches ${count} places in ${shown}. Add surrounding lines to make it unique, or set all=true.`);
    }
    // Function form so `$` sequences in the replacement are taken literally.
    const updated = input.all === true ? text.split(old).join(next) : text.replace(old, () => next);
    ctx.checkpoint?.(path);
    await writeFile(path, updated);
    const line = text.slice(0, text.indexOf(old)).split("\n").length;
    return `Edited ${shown}: ${count} replacement${count > 1 ? "s" : ""}, first at line ${line}.`;
  },
};
