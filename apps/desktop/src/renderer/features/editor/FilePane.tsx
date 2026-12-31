import { useEffect, useRef, useState } from "react";
import type { editor } from "monaco-editor";
import type { FileContent } from "@shared/api.ts";
import { errorText, nameOf } from "@/lib/words.ts";
import { useFiles } from "@/state/files.ts";
import { closeText, isUnsaved, openText, saveFile, takeDisk, type Open } from "./models.ts";
import "./editor.css";

const OPTIONS: editor.IStandaloneEditorConstructionOptions = {
  automaticLayout: true, fontFamily: '"Commit Mono", Consolas, monospace', fontSize: 12.8, lineHeight: 21, fontLigatures: false, minimap: { enabled: false }, scrollBeyondLastLine: false, renderLineHighlight: "none", lineNumbersMinChars: 4,
  lineDecorationsWidth: 12, glyphMargin: false, folding: false, overviewRulerLanes: 0, hideCursorInOverviewRuler: true, overviewRulerBorder: false, padding: { top: 4, bottom: 12 }, stickyScroll: { enabled: false }, tabSize: 2, fixedOverflowWidgets: true,
  scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false }, unicodeHighlight: { ambiguousCharacters: false }, guides: { indentation: false },
};

/** Colour says what a word is, and brackets need none. An editor turns it on for its text, so this comes after making one. */
const plainBrackets = (...models: editor.ITextModel[]) => models.forEach((m) => m.updateOptions({ bracketColorizationOptions: { enabled: false, independentColorPoolPerBracketType: false } }));

/** A file: its text to edit, optionally with what changed since the last commit, or a picture. */
export function FilePane({ path, changes }: { path: string; changes: boolean }) {
  const tick = useFiles((s) => s.tick);
  const [content, setContent] = useState<FileContent>();
  const [text, setText] = useState<Open>();
  /** A newer version on disk that would replace edits made here. */
  const [newer, setNewer] = useState<{ text: string; stamp: number }>();

  useEffect(() => {
    let current = true;
    void window.keyser.call("read", { path }).then(async (found) => {
      if (!current) return;
      if (found.kind !== "text") return setContent(found);
      const o = await openText(path, found.text, found.stamp);
      if (!current) return;
      if (found.stamp !== o.stamp) {
        if (isUnsaved(o) && found.text !== o.model.getValue()) setNewer({ text: found.text, stamp: found.stamp });
        else takeDisk(path, found.text, found.stamp);
      }
      setText(o);
      setContent(found);
    }, (e) => current && setContent({ kind: "other", why: /ENOENT/.test(errorText(e)) ? "This file is not there any more." : errorText(e) }));
    return () => void (current = false);
  }, [path, tick]);
  // The model goes with the tab, not with every drawing of it.
  useEffect(() => () => closeText(path), [path]);

  if (!content) return <div className="pane" />;
  if (content.kind === "picture") return <div className="pane"><div className="picture"><img src={content.url} alt={nameOf(path)} /></div></div>;
  if (content.kind === "other") return <div className="pane"><div className="pane-empty">{content.why}</div></div>;
  return (
    <div className="pane">
      {newer && (
        <div className="notice">
          <span className="cut space">This file changed on disk while you were editing it.</span>
          <button className="button" onClick={() => {
            takeDisk(path, newer.text, newer.stamp);
            setNewer(undefined);
          }}>Use the new version</button>
          <button className="button" onClick={() => void saveFile(path, true).then((done) => done && setNewer(undefined))}>Keep mine</button>
        </div>
      )}
      {text && <Code key={String(changes)} open={text} path={path} changes={changes} />}
    </div>
  );
}

function Code({ open, path, changes }: { open: Open; path: string; changes: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const tick = useFiles((s) => s.tick);
  const before = useRef<editor.ITextModel>(null);
  useEffect(() => {
    let gone = false;
    let clean = () => {};
    void import("@/lib/monaco.ts").then(async ({ monaco, languageOf }) => {
      const old = changes ? ((await window.keyser.call("gitBefore", { path }).catch(() => null)) ?? "") : undefined;
      if (gone || !ref.current || open.model.isDisposed()) return;
      if (old === undefined) {
        const e = monaco.editor.create(ref.current, { ...OPTIONS, model: open.model });
        plainBrackets(open.model);
        clean = () => e.dispose();
        return;
      }
      const original = monaco.editor.createModel(old, languageOf(path));
      before.current = original;
      const e = monaco.editor.createDiffEditor(ref.current, { ...OPTIONS, renderSideBySide: false, renderOverviewRuler: false, renderMarginRevertIcon: false, renderGutterMenu: false, hideUnchangedRegions: { enabled: false }, diffWordWrap: "off", originalEditable: false });
      e.setModel({ original, modified: open.model });
      plainBrackets(original, open.model);
      const once = e.onDidUpdateDiff(() => {
        once.dispose();
        const first = e.getLineChanges()?.[0];
        if (first) e.getModifiedEditor().revealLineInCenterIfOutsideViewport(Math.max(1, first.modifiedStartLineNumber));
      });
      clean = () => {
        e.dispose();
        original.dispose();
        before.current = null;
      };
    });
    return () => {
      gone = true;
      clean();
    };
  }, []);
  // A commit moves what "before" means.
  useEffect(() => {
    if (!before.current) return;
    void window.keyser.call("gitBefore", { path }).then((old) => {
      const model = before.current;
      if (model && !model.isDisposed() && model.getValue() !== (old ?? "")) model.setValue(old ?? "");
    }, () => {});
  }, [tick]);
  return <div className="editor" ref={ref} />;
}
