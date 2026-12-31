// Everything that differs from the last commit, one file under the other.
import { ArrowSquareOut, CaretDown, CaretRight } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { Diff, GitFile } from "@shared/api.ts";
import { Counts, DiffLines } from "@/components/DiffLines.tsx";
import { FileIcon } from "@/components/FileIcon.tsx";
import { count, folderOf, nameOf } from "@/lib/words.ts";
import { useFiles } from "@/state/files.ts";
import { usePanes } from "@/state/panes.ts";
import "./changes.css";

export function ChangesPane() {
  const { git } = useFiles();
  if (!git.repo) return <div className="pane"><div className="pane-empty">This folder is not in a git repository, so there is nothing to compare with. Keyser can still undo its own work in the chat.</div></div>;
  if (!git.files.length) return <div className="pane"><div className="pane-empty">Nothing has changed since the last commit.</div></div>;
  const sum = (key: "added" | "removed") => git.files.reduce((n, f) => n + f[key], 0);
  return (
    <div className="pane">
      <div className="head"><span className="cut">{count(git.files.length, "file")}{git.branch && ` on ${git.branch}`}</span><span className="space" /><Counts added={sum("added")} removed={sum("removed")} /></div>
      <div className="change-list">{git.files.map((f, i) => <Change key={f.path} file={f} start={i < 5 && f.added + f.removed < 400} />)}</div>
    </div>
  );
}

function Change({ file, start }: { file: GitFile; start: boolean }) {
  const [open, setOpen] = useState(start);
  const [diff, setDiff] = useState<Diff>();
  const tick = useFiles((s) => s.tick);
  useEffect(() => {
    let current = true;
    if (open) void window.keyser.call("gitDiff", { path: file.path }).then((d) => current && setDiff(d), () => current && setDiff([]));
    return () => void (current = false);
  }, [open, tick, file.path]);
  return (
    <section className="change">
      <div className="head" onClick={() => setOpen(!open)}>
        <button className="icon-button" style={{ width: 14 }} aria-expanded={open} aria-label={`Show the changes in ${file.path}`} onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}>{open ? <CaretDown size={11} /> : <CaretRight size={11} />}</button>
        <FileIcon name={nameOf(file.path)} />
        <b>{nameOf(file.path)}</b>
        <span className="dim cut">{file.mark === "A" ? "new" : file.mark === "D" ? "removed" : folderOf(file.path)}</span>
        <span className="space" />
        <Counts added={file.added} removed={file.removed} />
        {file.mark !== "D" && <button className="icon-button" aria-label={`Open ${file.path}`} title="Open the file" onClick={(e) => {
          e.stopPropagation();
          usePanes.getState().openFile(file.path, file.mark === "M");
        }}><ArrowSquareOut size={13} /></button>}
      </div>
      {open && diff && (diff.length ? <DiffLines runs={diff} path={file.path} /> : <div className="head dim" style={{ paddingLeft: 42 }}>No lines to show.</div>)}
    </section>
  );
}
