// Opens a file by a few letters of its name.
import { useEffect, useMemo, useState } from "react";
import { FileIcon } from "@/components/FileIcon.tsx";
import { find } from "@/lib/fuzzy.ts";
import { folderOf, nameOf } from "@/lib/words.ts";
import { attempt, useApp } from "@/state/app.ts";
import { usePanes } from "@/state/panes.ts";

export function Finder() {
  const [paths, setPaths] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const shown = useMemo(() => find(paths, query), [paths, query]);
  const close = () => useApp.setState({ finder: false });
  const open = (path: string | undefined) => {
    close();
    if (path) usePanes.getState().openFile(path);
  };
  useEffect(() => void attempt(window.keyser.call("allFiles")).then((all) => all && setPaths(all)), []);
  return (
    <div className="veil" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="finder" onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") close();
        else if (e.key === "Enter") open(shown[at]);
        else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          setAt((at + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % Math.max(1, shown.length));
        }
      }}>
        <input className="field" autoFocus placeholder="Find a file by name" value={query} onChange={(e) => {
          setQuery(e.target.value);
          setAt(0);
        }} />
        <ul role="listbox">
          {shown.map((path, i) => (
            <li key={path} role="option" aria-selected={i === at} ref={(el) => void (i === at && el?.scrollIntoView({ block: "nearest" }))} onMouseMove={() => setAt(i)} onClick={() => open(path)}>
              <FileIcon name={nameOf(path)} />{nameOf(path)}<span className="dim cut">{folderOf(path)}</span>
            </li>
          ))}
          {!shown.length && query && <li className="dim">No file matches.</li>}
        </ul>
      </div>
    </div>
  );
}
