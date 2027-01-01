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

/** Text that was typed and not saved, and the version of the file it was typed in. */
export interface Edit {
  text: string;
  stamp?: number;
}

/** Most characters of such text that are kept in case the window is lost. */
const KEPT = 1_000_000;
const open = new Map<string, Open>();
/** Unsaved text for files that are not open yet: one that was renamed, by its new path, or one from before a crash. */
const carried = new Map<string, Edit>();
/** Called after each edit, and when edits were saved. */
export const edited = new Set<() => void>();

/**
 * Everything that is typed and not saved, so that it can be brought back after the window was lost. When the window is
 * closed the person was asked about what they had before them and let it go, so then only what was not shown yet is kept.
 */
export function unsavedText(closing: boolean): Record<string, Edit> {
  const all = new Map(carried);
  if (!closing) for (const [path, o] of open) if (isUnsaved(o)) all.set(path, { text: o.model.getValue(), stamp: o.stamp });
  let left = KEPT;
  // One that is too long is left out by itself, and not all that come after it.
  return Object.fromEntries([...all].filter(([, { text }]) => text.length <= left && ((left -= text.length), true)));
}

/** A project is opened. What was typed in another one has no place in it, also where a file has the same name. */
export function bringBack(edits: Record<string, Edit>) {
  for (const path of [...open.keys()]) closeText(path);
  carried.clear();
  for (const [path, edit] of Object.entries(edits)) if (typeof edit?.text === "string") carried.set(path, edit);
}

/** A file is about to be shown under a new name. Edits that were not saved go with it. */
export function carryText(from: string, to: string) {
  const o = open.get(from);
  // One from before a crash may not have been shown yet.
  const kept = carried.get(from);
  carried.delete(from);
  if (o && isUnsaved(o)) carried.set(to, { text: o.model.getValue() });
  else if (!o && kept) carried.set(to, kept);
  useFiles.getState().setUnsaved(from, false);
}

export async function openText(path: string, text: string, stamp: number): Promise<Open> {
  const { monaco, languageOf } = await import("@/lib/monaco.ts");
  const there = open.get(path);
  if (there) return there;
  const model = monaco.editor.createModel(text, languageOf(path), monaco.Uri.from({ scheme: "file", path: `/${path}` }));
  const kept = carried.get(path);
  carried.delete(path);
  // With the older stamp the file counts as changed on disk since, and the person is asked which version to keep.
  const entry: Open = { model, stamp: kept?.stamp ?? stamp, saved: model.getAlternativeVersionId() };
  model.onDidChangeContent(() => {
    useFiles.getState().setUnsaved(path, model.getAlternativeVersionId() !== entry.saved);
    for (const tell of edited) tell();
  });
  open.set(path, entry);
  if (kept && kept.text !== text) model.pushEditOperations([], [{ range: model.getFullModelRange(), text: kept.text }], () => null);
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
    for (const tell of edited) tell();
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
