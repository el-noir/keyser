// The area beside the chat: files, terminals, web pages and changes, side by side, moved about by dragging their tabs.
import { ArrowsIn, ArrowsOut, CursorClick, GitDiff, GlobeSimple, Plus, TerminalWindow, X } from "@phosphor-icons/react";
import { useCallback, type ReactNode } from "react";
import { Separator, TabCloseButton, TabsetMaximizeButton, Workspace, type Orientation, type TabNode, type TabRenderProps, type TabsetNode, type WorkspaceImperativeHandle } from "react-resizable-panels";
import { FileIcon } from "@/components/FileIcon.tsx";
import { BrowserPane } from "@/features/browser/BrowserPane.tsx";
import { ChangesPane } from "@/features/changes/ChangesPane.tsx";
import { FilePane } from "@/features/editor/FilePane.tsx";
import { saveFile } from "@/features/editor/models.ts";
import { TerminalPane } from "@/features/terminal/TerminalPane.tsx";
import { shortcut } from "@/lib/keys.ts";
import { folderOf, nameOf } from "@/lib/words.ts";
import { useApp } from "@/state/app.ts";
import { useFiles } from "@/state/files.ts";
import { usePanes, type Layout, type Pane } from "@/state/panes.ts";

/** Asks before edits are thrown away, then closes. */
export function closePane(id: string) {
  const path = id.startsWith("file:") ? id.slice(5) : "";
  const close = () => {
    if (path) useFiles.getState().setUnsaved(path, false);
    usePanes.getState().close(id);
  };
  if (!path || !useFiles.getState().unsaved[path]) return close();
  useApp.setState({ confirm: { title: `Save ${nameOf(path)}?`, detail: "It has changes that are not saved.", buttons: [{ label: "Save", act: () => void saveFile(path).then((done) => done && close()) }, { label: "Don't save", act: close }, { label: "Cancel" }] } });
}

function Tab({ tab, props }: { tab: TabNode<Pane>; props: TabRenderProps }) {
  const { data } = tab;
  const unsaved = useFiles((s) => data.kind === "file" && Boolean(s.unsaved[data.path]));
  const icon: Record<Pane["kind"], ReactNode> = { file: <FileIcon name={tab.title ?? ""} />, terminal: <TerminalWindow size={14} />, browser: data.kind === "browser" && data.agent ? <CursorClick size={14} /> : <GlobeSimple size={14} />, changes: <GitDiff size={14} /> };
  return (
    <div {...props} className={`pane-tab ${data.kind} ${props.className ?? ""}`} data-tip={data.kind === "file" ? data.path : undefined} onAuxClick={(e) => e.button === 1 && closePane(tab.id)}>
      {icon[data.kind]}
      <b className="cut">{tab.title}</b>
      {data.kind === "file" && folderOf(data.path) && <span className="dim cut">{folderOf(data.path)}</span>}
      {unsaved && <span className="unsaved" title="Not saved" />}
      <TabCloseButton className="icon-button"><X size={12} /></TabCloseButton>
    </div>
  );
}

function Tools({ set }: { set: TabsetNode<Pane> }) {
  const tab = set.tabs.find((t) => t.id === set.selectedId) ?? set.tabs[0];
  const marks = useFiles((s) => s.marks);
  const { update, openTerminal } = usePanes();
  const data = tab?.data;
  return (
    <>
      {data?.kind === "file" && (data.changes || marks[data.path] === "M") && (
        <button className="icon-button" aria-pressed={data.changes} data-tip="Show what changed since the last commit" aria-label="Show what changed" onClick={() => update(tab!.id, { ...data, changes: !data.changes })}><GitDiff size={14} /></button>
      )}
      {data?.kind === "terminal" && <button className="icon-button" data-tip="New terminal" data-keys={shortcut("`")} aria-label="New terminal" onClick={openTerminal}><Plus size={14} /></button>}
      <TabsetMaximizeButton className="icon-button" aria-label="Fill the area" title={({ isMaximized }) => (isMaximized ? "Back to its place" : "Fill the area")}>{({ isMaximized }) => (isMaximized ? <ArrowsIn size={14} /> : <ArrowsOut size={14} />)}</TabsetMaximizeButton>
    </>
  );
}

const content = ({ id, data }: TabNode<Pane>) => {
  switch (data.kind) {
    case "file": return <FilePane path={data.path} changes={data.changes} />;
    case "terminal": return <TerminalPane id={id} />;
    case "browser": return <BrowserPane id={id} url={data.url} agent={data.agent} />;
    case "changes": return <ChangesPane />;
  }
};
const renderTab = (tab: TabNode<Pane>, props: TabRenderProps) => <Tab tab={tab} props={props} />;
const renderTools = (set: TabsetNode<Pane>) => <Tools set={set} />;
const renderSeam = (orientation: Orientation) => <Separator className="pane-seam" style={orientation === "horizontal" ? { width: 1 } : { height: 1 }} />;
const lazy = (tab: TabNode<Pane>) => tab.data.kind === "file";

export function Panes({ layout }: { layout: Layout }) {
  const { attach, moved } = usePanes.getState();
  const ref = useCallback((handle: WorkspaceImperativeHandle<Pane> | null) => attach(handle), []);
  return (
    <Workspace<Pane>
      id="panes" className="column" defaultModel={layout} workspaceRef={ref} onModelChanged={moved} renderTab={renderTab} renderTabContent={content} renderTabsetToolbar={renderTools} renderSeparator={renderSeam}
      lazyTabContent={lazy} tabRemovalSelectionBehavior="recent" tabsetMinWidth="160px" tabsetMinHeight="60px"
      onBeforeModelChange={({ reason, removedTabs }) => {
        const unsaved = reason === "close" && removedTabs.find((t) => t.data.kind === "file" && useFiles.getState().unsaved[t.data.path]);
        if (!unsaved) return true;
        closePane(unsaved.id);
        return false;
      }}
    />
  );
}
