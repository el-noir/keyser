import { ArrowCircleUp, ClockCounterClockwise, FolderSimple, GearSix, GitDiff, GlobeSimple, TerminalWindow, type Icon } from "@phosphor-icons/react";
import { shortcut } from "@/lib/keys.ts";
import { installUpdate, toggleDock, useApp } from "@/state/app.ts";
import { tabsOf, usePanes, type Pane } from "@/state/panes.ts";

/** The strip at the edge that opens everything beside the chat. */
export function Rail() {
  const { dock, settings, update, updating } = useApp();
  const { layout, openTerminal, openBrowser, openChanges } = usePanes();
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
      {items.map(([name, Icon, key, { on, act }]) => <button key={name} aria-pressed={on} title={key ? `${name} (${key})` : name} onClick={act}><Icon size={19} />{name}</button>)}
      <span className="space" />
      {update?.newer && <button className="update" title={`Keyser ${update.latest} is out. You have ${update.current}.`} disabled={updating} onClick={installUpdate}><ArrowCircleUp size={19} />{updating ? "Updating" : "Update"}</button>}
      <button aria-pressed={settings} onClick={() => useApp.setState({ settings: !settings })}><GearSix size={19} />Settings</button>
    </nav>
  );
}
