import { ClockCounterClockwise, FolderSimple, GearSix, GitDiff, GlobeSimple, TerminalWindow, type Icon } from "@phosphor-icons/react";
import { shortcut } from "@/lib/keys.ts";
import { toggleDock, useApp } from "@/state/app.ts";
import { useFiles } from "@/state/files.ts";
import { tabsOf, usePanes, type Pane } from "@/state/panes.ts";

/** The strip at the edge that opens everything beside the chat. */
export function Rail() {
  const { dock, settings } = useApp();
  const { layout, openTerminal, openBrowser, openChanges } = usePanes();
  const changed = useFiles((s) => s.git.files.length);
  const open = new Set(tabsOf(layout).map((t) => t.data.kind));
  const pane = (kind: Pane["kind"], act: () => void) => ({ on: open.has(kind), act });
  const items: [string, Icon, string, { on: boolean; act: () => void }][] = [
    ["Files", FolderSimple, shortcut("B"), { on: dock === "files", act: () => toggleDock("files") }],
    ["Terminal", TerminalWindow, shortcut("`"), pane("terminal", openTerminal)],
    ["Browser", GlobeSimple, "", pane("browser", () => openBrowser())],
    ["Changes", GitDiff, "", pane("changes", openChanges)],
    ["History", ClockCounterClockwise, "", { on: dock === "history", act: () => toggleDock("history") }],
  ];
  return (
    <nav className="rail" aria-label="Open beside the chat">
      {items.map(([name, Icon, key, { on, act }]) => <button key={name} aria-label={name} aria-pressed={on} data-tip={key ? name : undefined} data-keys={key || undefined} data-tip-side="left" onClick={act}><Icon size={18} />{name}{name === "Changes" && changed > 0 && <span className="badge" aria-hidden>{changed > 99 ? "99+" : changed}</span>}</button>)}
      <span className="space" />
      <button aria-pressed={settings} data-tip="Settings" data-keys={shortcut(",")} data-tip-side="left" onClick={() => useApp.setState({ settings: !settings })}><GearSix size={18} />Settings</button>
    </nav>
  );
}
