import { FolderOpen, X } from "@phosphor-icons/react";
import { FileIcon } from "@/components/FileIcon.tsx";
import { Logo } from "@/components/Logo.tsx";
import { arrows } from "@/lib/keys.ts";
import { modelName } from "@/lib/words.ts";
import { forgetFolder, openFolder, pickFolder, useApp } from "@/state/app.ts";
import "./start.css";

export function StartScreen() {
  const { recent, account } = useApp();
  return (
    <main className="start ambient">
      <div onKeyDown={arrows}>
        <span className="hero-badge"><Logo size={28} /></span>
        <h1>Open a project</h1>
        <p>Keyser works inside one folder at a time. Choose a folder with your code, or an empty one to start something new.</p>
        <button className="button main" autoFocus onClick={pickFolder}><FolderOpen size={15} />Open folder</button>
        {recent.length > 0 && <h2>Recent</h2>}
        {recent.map((r) => (
          <div key={r.root} className="recent">
            <button onClick={() => openFolder(r.root)}><FileIcon name={r.name} folder /><span>{r.name}</span><span className="dim cut">{r.root}</span></button>
            <button className="icon-button" aria-label={`Take ${r.name} off this list`} title="Take off this list" onClick={() => void forgetFolder(r.root)}><X size={12} /></button>
          </div>
        ))}
        {account?.model && <p className="dim answers">Answers come from {modelName(account.model)}. You can change that in Settings once a project is open.</p>}
      </div>
    </main>
  );
}
