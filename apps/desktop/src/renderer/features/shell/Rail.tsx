import { ArrowCircleUp, ClockCounterClockwise, DeviceMobile, FolderSimple, GearSix, GitDiff, GlobeSimple, TerminalWindow, type Icon } from "@phosphor-icons/react";
import { shortcut } from "@/lib/keys.ts";
import { installUpdate, toggleDock, useApp } from "@/state/app.ts";
import { useFiles } from "@/state/files.ts";
import { tabsOf, usePanes, type Pane } from "@/state/panes.ts";

/** The strip at the edge that opens everything beside the chat. */
export function Rail() {
  const { dock, settings, update, updating, phone, phones } = useApp();
  const online = phones?.devices.filter((d) => d.online).length ?? 0;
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
  // Settings cover the panes, so nothing behind them is marked as open, and a press brings that thing out instead of closing it unseen.
  const behind = (on: boolean, act: () => void) => {
    if (!settings) return act();
    useApp.setState({ settings: false });
    if (!on) act();
  };
  return (
    <nav className="rail" aria-label="Open beside the chat">
      {items.map(([name, Icon, key, { on, act }]) => <button key={name} aria-label={name} aria-pressed={on && !settings} data-tip={key ? name : undefined} data-keys={key || undefined} data-tip-side="left" onClick={() => behind(on, act)}><Icon size={18} />{name}{name === "Changes" && changed > 0 && <span className="badge" aria-hidden>{changed > 99 ? "99+" : changed}</span>}</button>)}
      <span className="space" />
      {update?.newer && <button className="update" aria-label="Update" data-tip={`Keyser ${update.latest} is out. You have ${update.current}.`} data-tip-side="left" disabled={updating} onClick={installUpdate}><ArrowCircleUp size={18} />{updating ? "Updating" : "Update"}</button>}
      <button aria-pressed={phone} data-tip={online ? `Use from phone. ${online === 1 ? "A phone is" : `${online} phones are`} connected.` : "Use Keyser from your phone"} data-tip-side="left" onClick={() => useApp.setState({ phone: !phone })}><DeviceMobile size={18} />Phone{online > 0 && <span className="badge on" aria-hidden />}</button>
      <button aria-pressed={settings} data-tip="Settings" data-keys={shortcut(",")} data-tip-side="left" onClick={() => useApp.setState({ settings: !settings })}><GearSix size={18} />Settings</button>
    </nav>
  );
}
