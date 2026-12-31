import { ArrowSquareOut, Eye, EyeSlash } from "@phosphor-icons/react";
import { useState } from "react";
import type { ProviderRow } from "@protocol/messages.ts";

export function KeyStep({ provider, trouble, onSave, onBack }: { provider: ProviderRow; trouble: string; onSave: (key: string) => Promise<void>; onBack: () => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(false);
  const page = provider.keyPage;
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      if (!key.trim() || busy) return;
      setBusy(true);
      void onSave(key).finally(() => setBusy(false));
    }}>
      <h1>Paste your {provider.name} key</h1>
      <p>It is saved on this computer only, and sent to {provider.name} and nowhere else.</p>
      {page && (
        <ol className="how">
          <li><span>Open <b>{page.replace("https://", "")}</b> and sign in.</span><button type="button" className="button" onClick={() => void window.keyser.call("openLink", { url: page })}>Open the page<ArrowSquareOut size={13} /></button></li>
          <li><span>Create a key there and copy it.</span></li>
          <li><span>Paste it below.</span></li>
        </ol>
      )}
      <div className="secret">
        <input className="field mono" type={shown ? "text" : "password"} autoFocus autoComplete="off" spellCheck={false} aria-label="API key" placeholder="Paste the key here" value={key} disabled={busy} onChange={(e) => setKey(e.target.value)} />
        <button type="button" className="icon-button" aria-label={shown ? "Hide the key" : "Show the key"} title={shown ? "Hide the key" : "Show the key"} aria-pressed={shown} onClick={() => setShown(!shown)}>{shown ? <EyeSlash size={15} /> : <Eye size={15} />}</button>
      </div>
      {trouble && !busy && <div className="trouble" role="alert">{trouble}</div>}
      <div className="foot">
        <button className="button main" disabled={!key.trim() || busy}>{busy && <span className="spinner" />}{busy ? `Checking it with ${provider.name}…` : "Check and save"}</button>
        <button type="button" className="button" disabled={busy} onClick={onBack}>Back</button>
      </div>
    </form>
  );
}
