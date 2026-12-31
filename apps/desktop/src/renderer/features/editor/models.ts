// The text of every open file. It outlives the pane that shows it, so moving a tab never loses an edit.
import type { editor } from "monaco-editor";
import { errorText } from "@/lib/words.ts";
import { say } from "@/state/app.ts";
import { useFiles } from "@/state/files.ts";

export interface Open {
  model: editor.ITextModel;
  /** When the file was last changed on disk, as far as this copy knows. */
  stamp: number;
  /** The model's version that is on disk. */
  saved: number;
}

const open = new Map<string, Open>();
/** What was typed and not saved in a file that has since been renamed, by its new path. */
const carried = new Map<string, string>();

/** A file is about to be shown under a new name. Edits that were not saved go with it. */
export function carryText(from: string, to: string) {
  const o = open.get(from);
  if (o && isUnsaved(o)) carried.set(to, o.model.getValue());
  useFiles.getState().setUnsaved(from, false);
}

export async function openText(path: string, text: string, stamp: number): Promise<Open> {
  const { monaco, languageOf } = await import("@/lib/monaco.ts");
  const there = open.get(path);
  if (there) return there;
  const model = monaco.editor.createModel(text, languageOf(path), monaco.Uri.from({ scheme: "file", path: `/${path}` }));
  const entry: Open = { model, stamp, saved: model.getAlternativeVersionId() };
  model.onDidChangeContent(() => useFiles.getState().setUnsaved(path, model.getAlternativeVersionId() !== entry.saved));
  open.set(path, entry);
  const kept = carried.get(path);
  carried.delete(path);
  if (kept !== undefined && kept !== text) model.pushEditOperations([], [{ range: model.getFullModelRange(), text: kept }], () => null);
  return entry;
}

export const isUnsaved = (o: Open) => o.model.getAlternativeVersionId() !== o.saved;

/** Takes over what is on disk, keeping the cursor where it was. */
export function takeDisk(path: string, text: string, stamp: number) {
  const o = open.get(path);
  if (!o) return;
  if (o.model.getValue() !== text) o.model.pushEditOperations([], [{ range: o.model.getFullModelRange(), text }], () => null);
  o.stamp = stamp;
  o.saved = o.model.getAlternativeVersionId();
  useFiles.getState().setUnsaved(path, false);
}

export async function saveFile(path: string, anyway = false): Promise<boolean> {
  const o = open.get(path);
  if (!o || (!isUnsaved(o) && !anyway)) return true;
  const version = o.model.getAlternativeVersionId();
  try {
    o.stamp = await window.keyser.call("write", { path, text: o.model.getValue(), ...(anyway ? {} : { stamp: o.stamp }) });
    o.saved = version;
    useFiles.getState().setUnsaved(path, isUnsaved(o));
    useFiles.getState().refresh();
    return true;
  } catch (e) {
    say(errorText(e));
    return false;
  }
}

export function closeText(path: string) {
  const model = open.get(path)?.model;
  open.delete(path);
  // The editor showing it is taken down right after this, and must still find it.
  if (model) setTimeout(() => model.dispose());
}
