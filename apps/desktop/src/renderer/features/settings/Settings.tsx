import { CaretDown, Monitor, Moon, Sun, X, type Icon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { CommandState, SettingRow } from "@protocol/messages.ts";
import type { OnClose, Theme } from "@shared/api.ts";
import { Logo } from "@/components/Logo.tsx";
import { MenuButton } from "@/components/Menu.tsx";
import { Keys } from "@/components/Tips.tsx";
import { arrows, shortcut } from "@/lib/keys.ts";
import { modelName } from "@/lib/words.ts";
import { account, attempt, checkUpdate, installUpdate, refreshAccount, say, setOnClose, setTheme, useApp } from "@/state/app.ts";
import { ACCENTS, setLook, useLook, type Motion } from "@/state/look.ts";
import "./settings.css";

const THEMES: { value: Theme; label: string; icon: Icon }[] = [{ value: "system", label: "Automatic", icon: Monitor }, { value: "light", label: "Light", icon: Sun }, { value: "dark", label: "Dark", icon: Moon }];
const ON_CLOSE: { value: OnClose; label: string; description: string }[] = [
  { value: "ask", label: "Ask me", description: "Keyser asks whether to keep working or stop." },
  { value: "keep", label: "Keep working", description: "Keyser carries on without the window, and tells you when it is done or has a question." },
  { value: "stop", label: "Stop the work", description: "Keyser stops. The conversation is kept, so you can carry on later." },
];
/** Choices named by a single word read better with a capital. */
const nice = (value: string) => ({ on: "On", off: "Off", auto: "Automatic", ask: "Always ask", "auto-edit": "Edit freely", "full-auto": "Never ask", technical: "Technical", plain: "Everyday" })[value] ?? value;

const MOTIONS: { value: Motion; label: string }[] = [{ value: "full", label: "Full" }, { value: "calm", label: "Calm" }, { value: "off", label: "Off" }];

export function Settings() {
  const look = useLook();
  const { account: state, theme, project, boot, update, updating, onClose } = useApp();
  const closing = ON_CLOSE.find((c) => c.value === onClose)!;
  const icon = boot?.platform === "darwin" ? "in the menu bar" : "by the clock";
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
  const isSwitch = (r: SettingRow) => r.choices.length === 2 && r.choices.every((c) => c.value === "on" || c.value === "off");
  const save = (r: SettingRow, value: string) => void attempt(account("saveSetting", { key: r.key, value })).then(load);
  const keys: [string, string][] = [["Search files and actions", shortcut("K")], ["Find a file", shortcut("P")], ["New chat", shortcut("T")], ["Close the chat or pane", shortcut("W")], ["Show or hide files", shortcut("B")], ["Open a terminal", shortcut("`")], ["Save the file", shortcut("S")], ["Settings", shortcut(",")], ["Stop Keyser", "Esc"]];
  return (
    <main className="settings" aria-label="Settings" onKeyDown={(e) => e.key === "Escape" && close()}>
      <div>
        <h1>Settings<button className="icon-button" aria-label="Close settings" data-tip="Close" data-keys="Esc" onClick={close}><X size={15} /></button></h1>

        <h2>Model</h2>
        <section className="group">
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
        </section>

        <h2>How Keyser works</h2>
        <p className="dim">Shared with Keyser in the terminal. Chats that are already open keep what they started with.</p>
        {rows.length > 0 && (
          <section className="group">
            {rows.map((r) => (
              <div key={r.key} className="setting">
                <div><div>{r.label}</div><div className="dim">{r.choices.find((c) => c.value === r.value)?.description}</div></div>
                {isSwitch(r) ? <button className="switch" role="switch" aria-checked={r.value === "on"} aria-label={r.label} onClick={() => save(r, r.value === "on" ? "off" : "on")} />
                  : <MenuButton className="button" label={`${r.label}: ${nice(r.value)}`} items={r.choices.map((c) => ({ label: nice(c.value), detail: c.description, chosen: c.value === r.value, act: () => save(r, c.value) }))}>{nice(r.value)}<CaretDown size={11} /></MenuButton>}
              </div>
            ))}
          </section>
        )}

        <h2>In the background</h2>
        <section className="group">
          <div className="setting">
            <div><div>Closing the window while Keyser is working</div><div className="dim">{closing.description}{onClose !== "stop" && ` While it works with no window, a Keyser icon ${icon} shows what it is doing and can stop it.`}</div></div>
            <MenuButton className="button" label={`Closing the window while Keyser is working: ${closing.label}`} items={ON_CLOSE.map((c) => ({ label: c.label, detail: c.description, chosen: c.value === onClose, act: () => void setOnClose(c.value) }))}>{closing.label}<CaretDown size={11} /></MenuButton>
          </div>
        </section>

        <h2>Look</h2>
        <section className="group">
          <div className="setting">
            <div><div>Colours</div><div className="dim">{theme === "system" ? "Follows this computer, light by day and dark by night if it is set that way." : theme === "dark" ? "Dark, whatever this computer uses." : "Light, whatever this computer uses."}</div></div>
            <div className="segments" role="radiogroup" aria-label="Colours" onKeyDown={arrows}>
              {THEMES.map((t) => <button key={t.value} role="radio" aria-checked={t.value === theme} onClick={() => void setTheme(t.value)}><t.icon size={14} />{t.label}</button>)}
            </div>
          </div>
          <div className="setting">
            <div><div>Accent</div><div className="dim">The colour of what is alive in the window: what Keyser is doing, what is chosen, what you send.</div></div>
            <div className="swatches" role="radiogroup" aria-label="Accent" onKeyDown={arrows}>
              {ACCENTS.map((a) => <button key={a} role="radio" aria-checked={a === look.accent} aria-label={a} data-tip={a[0]!.toUpperCase() + a.slice(1)} data-accent={a} onClick={() => setLook({ accent: a })}><i /></button>)}
            </div>
          </div>
          <div className="setting">
            <div><div>Movement</div><div className="dim">{look.motion === "full" ? "Everything moves: steps arrive, changes are written out, lights run while Keyser works." : look.motion === "calm" ? "Things still arrive and leave smoothly. Nothing moves in a loop." : "Nothing moves. Everything appears at once."}</div></div>
            <div className="segments" role="radiogroup" aria-label="Movement" onKeyDown={arrows}>
              {MOTIONS.map((m) => <button key={m.value} role="radio" aria-checked={m.value === look.motion} onClick={() => setLook({ motion: m.value })}>{m.label}</button>)}
            </div>
          </div>
          <div className="setting">
            <div><div>Follow Keyser's work</div><div className="dim">A file Keyser changes opens beside the chat with the change marked, and the files list shows where it is reading.</div></div>
            <button className="switch" role="switch" aria-checked={look.follow} aria-label="Follow Keyser's work" onClick={() => setLook({ follow: !look.follow })} />
          </div>
          <div className="setting">
            <div><div>Small window while you are elsewhere</div><div className="dim">While Keyser works and its window is closed, made small or behind another app, a small window stays on top and shows what it is doing. It goes when you come back.</div></div>
            <button className="switch" role="switch" aria-checked={look.mini} aria-label="Small window while you are elsewhere" onClick={() => setLook({ mini: !look.mini })} />
          </div>
        </section>

        <h2>Updates and the terminal</h2>
        <section className="group">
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
        </section>

        <h2>Keys</h2>
        <section className="group keys-list">
          {keys.map(([what, k]) => <div key={what} className="setting"><div>{what}</div><Keys keys={k} /></div>)}
        </section>

        <p className="dim about"><Logo size={13} />Keyser for desktop {boot?.version} (beta){state && `, with Keyser ${state.version}`}</p>
      </div>
    </main>
  );
}
