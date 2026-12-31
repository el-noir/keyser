// Signing in to a plan through the browser. How the sign-in itself works is the account side's business; this is what
// the person sees while it happens.
import { ArrowSquareOut } from "@phosphor-icons/react";
import { useState } from "react";
import type { ProviderRow } from "@protocol/messages.ts";
import { arrows } from "@/lib/keys.ts";
import { useApp } from "@/state/app.ts";

export function SignInStep({ provider, onCode, onBack }: { provider: ProviderRow; onCode: (code: string) => Promise<void>; onBack: () => void }) {
  const url = useApp((s) => s.signInUrl);
  return (
    <>
      <h1>Sign in with your browser</h1>
      <p>Keyser has opened the sign-in for {provider.name} in your browser.{provider.needsCode ? " Approve it there, then paste the code it shows below." : " Come back here once you have signed in."}</p>
      {!provider.needsCode && <div className="looking"><span className="spinner" />Waiting for you to finish in the browser…</div>}
      {provider.needsCode && <CodeForm onCode={onCode} />}
      {provider.about?.map((line, i) => <p key={i} className="dim small">{line}</p>)}
      <div className="foot">
        <button className="button" onClick={onBack}>Back</button>
        {url && <button className="button" onClick={() => void window.keyser.call("openLink", { url })}>Open the page again<ArrowSquareOut size={13} /></button>}
      </div>
    </>
  );
}

/** Another program on this computer is signed in already. Its sign-in is used only once the person says so. */
export function FoundStep({ provider, onContinue, onOther, onBack }: { provider: ProviderRow; onContinue: () => void; onOther: () => void; onBack: () => void }) {
  return (
    <>
      <h1>{provider.borrowedFrom} is already signed in</h1>
      <p>{provider.borrowedFrom} on this computer is signed in to a Claude plan, and Keyser can use that sign-in. Nothing opens in your browser. You can also sign in with another account, which Keyser then uses instead.</p>
      <div className="choices" onKeyDown={arrows}>
        <button className="choice" autoFocus onClick={onContinue}><span>Continue with the {provider.borrowedFrom} sign-in</span></button>
        <button className="choice" onClick={onOther}><span>Sign in with a different account</span><span className="dim hint">opens your browser</span></button>
      </div>
      <div className="foot"><button className="button" onClick={onBack}>Back</button></div>
    </>
  );
}

function CodeForm({ onCode }: { onCode: (code: string) => Promise<void> }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form className="code" onSubmit={(e) => {
      e.preventDefault();
      if (!code.trim() || busy) return;
      setBusy(true);
      void onCode(code.trim()).finally(() => setBusy(false));
    }}>
      <input className="field mono" autoFocus autoComplete="off" spellCheck={false} aria-label="Authorization code" placeholder="Paste the code here" value={code} onChange={(e) => setCode(e.target.value)} />
      <button className="button main" disabled={!code.trim() || busy}>{busy && <span className="spinner" />}{busy ? "Signing in…" : "Finish signing in"}</button>
    </form>
  );
}
