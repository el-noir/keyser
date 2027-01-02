import { CaretDown, CaretRight, FolderDashed, GitBranch, MagnifyingGlass, Plus, X } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { Entry } from "@shared/api.ts";
import { FileIcon } from "@/components/FileIcon.tsx";
import { Menu, type MenuItem, type MenuPlace } from "@/components/Menu.tsx";
import { shortcut } from "@/lib/keys.ts";
import { folderOf, nameOf } from "@/lib/words.ts";
import { attempt, toggleDock, useApp } from "@/state/app.ts";
import { mention } from "@/state/chats.ts";
import { onDisk, useFiles } from "@/state/files.ts";
import { useLive } from "@/state/live.ts";
import { tabsOf, usePanes } from "@/state/panes.ts";
import { carryText } from "@/features/editor/models.ts";
import "./files.css";

interface Row extends Entry {
  depth: number;
}
/** A name being typed: for something new in a folder, or for something that has a name already. */
type Naming = { in: string; folder: boolean } | { path: string };

const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

/** A file or folder got a new name: the tabs that show it, or what is in it, go with it, and so does what was typed in them. */
function follow(from: string, to: string) {
  const panes = usePanes.getState();
  for (const tab of tabsOf(panes.layout)) {
    if (tab.data.kind !== "file" || (tab.data.path !== from && !tab.data.path.startsWith(`${from}/`))) continue;
    const next = `${to}${tab.data.path.slice(from.length)}`;
    carryText(tab.data.path, next);
    panes.close(tab.id);
    panes.openFile(next, tab.data.changes);
  }
}

function visible(folders: Record<string, Entry[]>, open: Record<string, true>, folder = "", depth = 0): Row[] {
  return (folders[folder] ?? []).flatMap((e) => [{ ...e, depth }, ...(e.folder && open[e.path] ? visible(folders, open, e.path, depth + 1) : [])]);
}

export function FileTree() {
  const project = useApp((s) => s.project)!;
  const { folders, open, selected, marks, git, toggle, select } = useFiles();
  const [menu, setMenu] = useState<{ place: MenuPlace; row?: Row; head?: boolean }>();
  const [naming, setNaming] = useState<Naming>();
  const tree = useRef<HTMLDivElement>(null);
  const live = useLive((s) => s.files);
  const rows = visible(folders, open);

  // Scrolling gives back a promise, which an effect must not.
  useEffect(() => void tree.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }), [selected]);

  const start = (row: Row) => {
    select(row.path);
    if (row.folder) toggle(row.path);
    else usePanes.getState().openFile(row.path);
  };
  const makeIn = (folder: string, isFolder: boolean) => {
    if (folder) toggle(folder, true);
    setNaming({ in: folder, folder: isFolder });
  };
  const remove = (row: Row) => useApp.setState({ confirm: { title: `Delete ${row.name}?`, detail: `It moves to the ${useApp.getState().boot?.platform === "win32" ? "Recycle Bin" : "Trash"}, so you can get it back.`, buttons: [{ label: "Delete", act: () => void onDisk(window.keyser.call("trash", { path: row.path }), folderOf(row.path)) }, { label: "Cancel" }] } });

  const name = async (typed: string) => {
    const now = naming;
    setNaming(undefined);
    const text = typed.trim().replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
    if (!now || !text) return;
    if ("path" in now) {
      if (text !== nameOf(now.path) && (await onDisk(window.keyser.call("rename", { from: now.path, to: join(folderOf(now.path), text) }), folderOf(now.path)))) follow(now.path, join(folderOf(now.path), text));
      return;
    }
    const path = join(now.in, text);
    if ((await onDisk(window.keyser.call("create", { path, folder: now.folder }), now.in)) && !now.folder) usePanes.getState().openFile(path);
  };

  const press = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement) return;
    const at = rows.findIndex((r) => r.path === selected);
    const row = rows[at];
    const act: Record<string, (() => void) | undefined> = {
      ArrowDown: () => rows[at + 1] && select(rows[at + 1]!.path),
      ArrowUp: () => rows[Math.max(0, at - 1)] && select(rows[Math.max(0, at - 1)]!.path),
      ArrowRight: () => row?.folder && toggle(row.path, true),
      ArrowLeft: () => row && (row.folder && open[row.path] ? toggle(row.path, false) : folderOf(row.path) && select(folderOf(row.path))),
      Enter: () => row && start(row),
      F2: () => row && setNaming({ path: row.path }),
      Delete: () => row && remove(row),
    };
    if (!act[e.key]) return;
    e.preventDefault();
    act[e.key]!();
  };

  const items = (row?: Row): MenuItem[] => {
    const folder = row ? (row.folder ? row.path : folderOf(row.path)) : "";
    return [
      { label: "New file", act: () => makeIn(folder, false) },
      { label: "New folder", act: () => makeIn(folder, true) },
      ...(row ? [
        "line" as const,
        { label: "Add to the message", act: () => mention(row.path) },
        { label: "Copy path", act: () => void navigator.clipboard.writeText(row.path) },
        { label: "Show in folder", act: () => void attempt(window.keyser.call("reveal", { path: row.path })) },
        "line" as const,
        { label: "Rename", keys: "F2", act: () => setNaming({ path: row.path }) },
        { label: "Delete", keys: "Del", danger: true, act: () => remove(row) },
      ] : []),
    ];
  };

  const adding = naming && "in" in naming ? naming : undefined;
  const input = (depth: number, value = "") => <NameInput key="name" depth={depth} value={value} onDone={(text) => void name(text)} />;
  const parent = adding?.in ? rows.find((r) => r.path === adding.in) : undefined;
  return (
    <section className="dock" aria-label="Files">
      <div className="head">
        <b className="cut" data-tip={project.root}>{project.name}</b>
        {git.branch && <span className="chip" data-tip={`On the git branch ${git.branch}${git.files.length ? `, ${git.files.length} changed` : ""}`}><GitBranch size={12} /><span className="cut">{git.branch}</span></span>}
        <span className="space" />
        <button className="icon-button" aria-label="Find a file" data-tip="Find a file" data-keys={shortcut("P")} onClick={() => useApp.setState({ finder: true })}><MagnifyingGlass size={14} /></button>
        <button className="icon-button" aria-label="New file or folder" data-tip="New file or folder" aria-haspopup="menu" aria-expanded={menu && !menu.row && menu.head ? true : undefined} onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setMenu({ place: { x: box.left, y: box.bottom + 4 }, head: true });
        }}><Plus size={14} /></button>
        <button className="icon-button" aria-label="Close files" data-tip="Hide files" data-keys={shortcut("B")} onClick={() => toggleDock("files")}><X size={14} /></button>
      </div>
      <div ref={tree} className="tree" role="tree" tabIndex={0} onKeyDown={press} onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ place: { x: e.clientX, y: e.clientY } });
      }}>
        {adding && !adding.in && input(0)}
        {rows.map((row) => {
          const mark = marks[row.path];
          if (naming && "path" in naming && naming.path === row.path) return input(row.depth, row.name);
          return [
            <div key={row.path} role="treeitem" aria-selected={row.path === selected} aria-expanded={row.folder ? Boolean(open[row.path]) : undefined} className={`tree-row ${mark ?? ""}${live[row.path] ? ` live ${live[row.path]}` : ""}`} style={{ paddingLeft: 8 + row.depth * 15, "--depth": row.depth } as CSSProperties} onClick={() => start(row)} onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              select(row.path);
              setMenu({ place: { x: e.clientX, y: e.clientY }, row });
            }}>
              <span className="caret">{row.folder && (open[row.path] ? <CaretDown size={11} /> : <CaretRight size={11} />)}</span>
              <FileIcon name={row.name} folder={row.folder} open={Boolean(open[row.path])} />
              <span className="cut">{row.name}</span>
              {live[row.path] && <span className="doing ambient">{live[row.path] === "edit" ? "editing" : "reading"}</span>}
              {mark && <span className="mark" data-tip={mark === "A" ? "New since the last commit" : mark === "D" ? "Removed" : "Changed since the last commit"}>{mark}</span>}
            </div>,
            ...(parent?.path === row.path ? [input(row.depth + 1)] : []),
          ];
        })}
        {folders[""]?.length === 0 && !naming && <div className="pane-empty"><FolderDashed size={30} weight="light" /><h3>Nothing here yet</h3><p>Ask Keyser to start something, or add a file yourself.</p><button className="button" onClick={() => makeIn("", false)}>New file</button></div>}
      </div>
      {menu && <Menu items={items(menu.row)} place={menu.place} onClose={() => setMenu(undefined)} />}
    </section>
  );
}

function NameInput({ depth, value, onDone }: { depth: number; value: string; onDone: (text: string) => void }) {
  const done = useRef(false);
  const end = (text: string) => {
    if (done.current) return;
    done.current = true;
    onDone(text);
  };
  return (
    <div className="tree-row naming" style={{ paddingLeft: 8 + depth * 15 + 18, "--depth": depth } as CSSProperties}>
      <input autoFocus aria-label="Name" defaultValue={value} spellCheck={false} onFocus={(e) => e.target.setSelectionRange(0, value.lastIndexOf(".") > 0 ? value.lastIndexOf(".") : value.length)} onBlur={(e) => end(e.target.value)} onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") end(e.currentTarget.value);
        if (e.key === "Escape") end("");
      }} />
    </div>
  );
}
