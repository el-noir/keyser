// One box for everything: a few letters find a file, a chat, or something the app can do.
import { ArrowsClockwise, ChatCircle, ClockCounterClockwise, DeviceMobile, FolderOpen, FolderSimple, GearSix, GitDiff, GlobeSimple, MagnifyingGlass, Moon, PictureInPicture, Plus, Robot, Sun, TerminalWindow, AppWindow, type Icon } from "@phosphor-icons/react";
import { setLook, useLook } from "@/state/look.ts";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { FileIcon } from "@/components/FileIcon.tsx";
import { Keys } from "@/components/Tips.tsx";
import { find, score } from "@/lib/fuzzy.ts";
import { shortcut } from "@/lib/keys.ts";
import { folderOf, nameOf } from "@/lib/words.ts";
import { attempt, pickFolder, setTheme, toggleDock, useApp } from "@/state/app.ts";
import { useChats } from "@/state/chats.ts";
import { miniOf } from "@/state/mini.ts";
import { useFiles } from "@/state/files.ts";
import { usePanes } from "@/state/panes.ts";

interface Row {
  key: string;
  group: string;
  icon: ReactNode;
  label: string;
  detail?: string;
  keys?: string;
  act: () => void;
}

/** What the app can do, in the words on its buttons. */
function actions(): Row[] {
  const app = useApp.getState();
  const panes = usePanes.getState();
  const { pinned } = useLook.getState();
  const one = (label: string, I: Icon, act: () => void, keys = "", detail = ""): Row => ({ key: `do:${label}`, group: "Actions", icon: <I size={15} />, label, act, ...(keys ? { keys } : {}), ...(detail ? { detail } : {}) });
  return [
    one("New chat", Plus, () => useChats.getState().open(), shortcut("T")),
    one("Open a terminal", TerminalWindow, panes.openTerminal, shortcut("`")),
    one("Open the browser", GlobeSimple, () => panes.openBrowser()),
    one("Show changes", GitDiff, panes.openChanges, "", "since the last commit"),
    one(app.dock === "files" ? "Hide files" : "Show files", FolderSimple, () => toggleDock("files"), shortcut("B")),
    one(app.dock === "history" ? "Hide history" : "Show history", ClockCounterClockwise, () => toggleDock("history"), "", "go back to an earlier message"),
    one("Settings", GearSix, () => useApp.setState({ settings: true }), shortcut(",")),
    ...(app.project ? [one(pinned ? "Close the small window" : "Show the small window", PictureInPicture, () => setLook({ pinned: !pinned }), "", "Keyser in a corner, above other apps")] : []),
    one("Use from phone", DeviceMobile, () => useApp.setState({ phone: true }), "", "watch and answer Keyser from your phone"),
    one("Choose a model", Robot, () => useApp.setState({ settings: false, setup: true })),
    one("Open folder…", FolderOpen, pickFolder),
    one("New window", AppWindow, () => void window.keyser.call("newWindow")),
    ...(app.dark ? [one("Use light colours", Sun, () => void setTheme("light"))] : [one("Use dark colours", Moon, () => void setTheme("dark"))]),
    one("Read the files again", ArrowsClockwise, () => useFiles.getState().changed(["", ...Object.keys(useFiles.getState().open)]), "", "if something changed outside the app"),
  ];
}

export function Finder() {
  const [paths, setPaths] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const { chats, order, active, select } = useChats();
  const close = () => useApp.setState({ finder: false });
  useEffect(() => void attempt(window.keyser.call("allFiles")).then((all) => all && setPaths(all)), []);

  const shown = useMemo(() => {
    const q = query.trim();
    const match = (rows: Row[]) => (q ? rows.map((r) => ({ r, points: score(r.label, q) })).filter((x) => x.points !== undefined && x.points > 0).sort((a, b) => b.points! - a.points!).map((x) => x.r) : rows);
    // A chat that is at work, or waits for an answer, says so, and those come before everything when nothing is typed.
    const now = Date.now();
    const talks = order.filter((k) => k !== active && chats[k]).map((k): Row & { rank: number } => {
      const view = miniOf(chats[k]!, now);
      const busy = view.phase === "asking" || view.phase === "working";
      return {
        key: `chat:${k}`, group: busy ? "At work" : "Chats", rank: view.phase === "asking" ? 0 : busy ? 1 : 2, label: chats[k]!.title, act: () => select(k),
        icon: busy ? <i className={`at-work k-${view.kind}`} aria-hidden /> : <ChatCircle size={15} />,
        ...(busy ? { detail: view.phase === "asking" ? view.headline : `${view.headline} ${view.subject}`.trim() } : {}),
      };
    }).sort((a, b) => a.rank - b.rank);
    const busy = talks.filter((t) => t.rank < 2);
    const files = (q ? find(paths, q, 30) : []).map((path): Row => ({ key: `file:${path}`, group: "Files", icon: <FileIcon name={nameOf(path)} />, label: nameOf(path), detail: folderOf(path), act: () => usePanes.getState().openFile(path) }));
    // With something typed, files come first: that is what most letters are for.
    return q ? [...files.slice(0, 8), ...match(actions()).slice(0, 4), ...match(talks).slice(0, 3), ...files.slice(8)] : [...busy, ...actions(), ...talks.filter((t) => t.rank === 2)];
  }, [query, paths, order, active, chats]);

  const run = (row: Row | undefined) => {
    close();
    row?.act();
  };
  return (
    <div className="veil high" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="finder" role="dialog" aria-label="Search files and actions" onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") close();
        else if (e.key === "Enter") run(shown[at]);
        else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          setAt((at + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % Math.max(1, shown.length));
        }
      }}>
        <label><MagnifyingGlass size={15} /><input autoFocus placeholder="Find a file, or something to do" aria-label="Search" spellCheck={false} value={query} onChange={(e) => {
          setQuery(e.target.value);
          setAt(0);
        }} /></label>
        <ul role="listbox">
          {shown.map((row, i) => [
            row.group !== shown[i - 1]?.group && <li key={`${row.group}${i}`} className="heading" role="presentation">{row.group}</li>,
            <li key={row.key} role="option" aria-selected={i === at} ref={(el) => void (i === at && el?.scrollIntoView({ block: "nearest" }))} onMouseMove={() => i !== at && setAt(i)} onClick={() => run(row)}>
              {row.icon}<span className="cut">{row.label}</span>{row.detail && <span className="dim cut">{row.detail}</span>}{row.keys && <Keys keys={row.keys} />}
            </li>,
          ])}
          {!shown.length && <li className="none">Nothing matches “{query.trim()}”.</li>}
        </ul>
        <footer><span><kbd className="key">↑</kbd><kbd className="key">↓</kbd>to move</span><span><kbd className="key">Enter</kbd>to open</span><span><kbd className="key">Esc</kbd>to close</span></footer>
      </div>
    </div>
  );
}
