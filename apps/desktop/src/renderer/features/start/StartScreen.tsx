import { X } from "@phosphor-icons/react";
import { FileIcon } from "@/components/FileIcon.tsx";
import { Logo } from "@/components/Logo.tsx";
import { arrows } from "@/lib/keys.ts";
import { forgetFolder, openFolder, pickFolder, useApp } from "@/state/app.ts";
import "./start.css";

export function StartScreen() {
  const { recent } = useApp();
  return (
    <main className="start">
      <div onKeyDown={arrows}>
        <Logo size={34} />
        <h1>Open a project</h1>
        <p>Keyser works in one folder at a time. Pick the one you want to work on.</p>
        <button className="button main" autoFocus onClick={pickFolder}>Open folder</button>
        {recent.length > 0 && <h2>Recent</h2>}
        {recent.map((r) => (
          <div key={r.root} className="recent">
            <button onClick={() => openFolder(r.root)}><FileIcon name={r.name} folder /><span>{r.name}</span><span className="dim cut">{r.root}</span></button>
            <button className="icon-button" aria-label={`Take ${r.name} off this list`} title="Take off this list" onClick={() => void forgetFolder(r.root)}><X size={12} /></button>
          </div>
        ))}
      </div>
    </main>
  );
}
