import { CaretDown, X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { CommandState, SettingRow } from "@protocol/messages.ts";
import type { Theme } from "@shared/api.ts";
import { MenuButton } from "@/components/Menu.tsx";
import { modelName } from "@/lib/words.ts";
import { account, attempt, checkUpdate, installUpdate, refreshAccount, say, setTheme, useApp } from "@/state/app.ts";
import "./settings.css";

const THEMES: { value: Theme; label: string }[] = [{ value: "system", label: "Same as this computer" }, { value: "dark", label: "Dark" }, { value: "light", label: "Light" }];
/** Choices named by a single word read better with a capital. */
const nice = (value: string) => ({ on: "On", off: "Off", auto: "Automatic", ask: "Always ask", "auto-edit": "Edit freely", "full-auto": "Never ask", technical: "Technical", plain: "Everyday" })[value] ?? value;

export function Settings() {
  const { account: state, theme, project, boot, update, updating } = useApp();
  const [command, setCommand] = useState<CommandState>();
  const commandDo = async (what: "status" | "install" | "remove") => {
    const found = await attempt(window.keyser.call("command", { do: what }));
    if (found) setCommand(found);
  };
  const [rows, setRows] = useState<SettingRow[]>([]);
  const load = async () => {
    const found = await attempt(account("settings", { folder: project!.root }));
    if (found) setRows(found);
  };
  useEffect(() => {
    void load();
    void refreshAccount();
    void commandDo("status");
  }, []);
  const close = () => useApp.setState({ settings: false });
  const signedIn = state?.providers.filter((p) => p.ready) ?? [];
  return (
    <main className="settings" onKeyDown={(e) => e.key === "Escape" && close()}>
      <div>
        <h1>Settings<button className="icon-button" aria-label="Close settings" onClick={close}><X size={15} /></button></h1>

        <h2>Model</h2>
        <div className="setting">
          <div><div>{state?.model ? modelName(state.model) : "None chosen yet"}</div><div className="dim">New chats start with this model.</div></div>
          <button className="button" onClick={() => useApp.setState({ settings: false, setup: true })}>Change</button>
        </div>
        {signedIn.map((p) => (
          <div key={p.id} className="setting">
            <div><div>{p.name}</div><div className="dim">{p.note}</div></div>
            {p.signIn === "key" && /saved/.test(p.note) && <button className="button" onClick={() => useApp.setState({ confirm: { title: `Remove the ${p.name} key?`, detail: "Keyser forgets it. The key itself keeps working until you delete it with the provider.", buttons: [{ label: "Remove", act: () => void attempt(account("removeKey", { provider: p.id })).then(refreshAccount) }, { label: "Cancel" }] } })}>Remove key</button>}
            {p.borrowedFrom && <button className="button" onClick={() => useApp.setState({ settings: false, setup: true })}>Use another account</button>}
            {p.plan && <button className="button" onClick={() => useApp.setState({ confirm: { title: `Sign out of ${p.name}?`, detail: "Keyser forgets this sign-in on this computer. New chats will need a model again.", buttons: [{ label: "Sign out", act: () => void attempt(account("signOut", { provider: p.id })).then((note) => { void refreshAccount(); if (typeof note === "string" && note) say(note); }) }, { label: "Cancel" }] } })}>Sign out</button>}
          </div>
        ))}

        <h2>How Keyser works</h2>
        <p className="dim">Shared with Keyser in the terminal. Chats that are already open keep what they started with.</p>
        {rows.map((r) => (
          <div key={r.key} className="setting">
            <div><div>{r.label}</div><div className="dim">{r.choices.find((c) => c.value === r.value)?.description}</div></div>
            <MenuButton className="button" label={`${r.label}: ${nice(r.value)}`} items={r.choices.map((c) => ({ label: nice(c.value), detail: c.description, chosen: c.value === r.value, act: () => void attempt(account("saveSetting", { key: r.key, value: c.value })).then(load) }))}>{nice(r.value)}<CaretDown size={11} /></MenuButton>
          </div>
        ))}

        <h2>Look</h2>
        <div className="setting">
          <div>Colours</div>
          <MenuButton className="button" label="Colours" items={THEMES.map((t) => ({ label: t.label, chosen: t.value === theme, act: () => void setTheme(t.value) }))}>{THEMES.find((t) => t.value === theme)?.label}<CaretDown size={11} /></MenuButton>
        </div>
        <h2>Updates and the terminal</h2>
        <div className="setting">
          <div><div>{update?.newer ? `Keyser ${update.latest} is out` : "Keyser is up to date"}</div><div className="dim">{update?.off ? `Keyser does not look for new versions by itself, because ${update.off}.` : `You have ${boot?.version}. Keyser looks for a new version once a day.`}</div></div>
          {update?.newer ? <button className="button main" disabled={updating} onClick={installUpdate}>{updating ? "Downloading…" : `Update to ${update.latest}`}</button> : <button className="button" onClick={() => void checkUpdate(true)}>Check now</button>}
        </div>
        {command && (
          <div className="setting">
            <div>
              <div>The keyser command{command.installed ? ` ${command.version ?? ""}` : ""}</div>
              <div className="dim">{!command.installed ? "Type keyser in a terminal to work there. It shares your sign-ins, settings and chats with this app." : command.onPath ? `In ${command.path}. Open a new terminal and type keyser.` : `In ${command.path}. Your terminal does not look in that folder yet. Add this line to your shell's startup file: ${command.hint ?? ""}`}</div>
            </div>
            {command.installed ? <button className="button" onClick={() => void commandDo("remove")}>Remove</button> : <button className="button" onClick={() => void commandDo("install")}>Install</button>}
          </div>
        )}
        <p className="dim" style={{ marginTop: 26 }}>Keyser for desktop {boot?.version} (beta){state && `, with Keyser ${state.version}`}</p>
      </div>
    </main>
  );
}
