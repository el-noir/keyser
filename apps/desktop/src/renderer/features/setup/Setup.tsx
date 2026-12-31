// Choosing who answers: a provider, its key or sign-in, and a model. Also used from Settings to change any of them.
import { useEffect, useState } from "react";
import type { ProviderRow } from "@protocol/messages.ts";
import { arrows } from "@/lib/keys.ts";
import { errorText } from "@/lib/words.ts";
import { account, finishSetup, refreshAccount, useApp } from "@/state/app.ts";
import "./setup.css";

type Step = { at: "provider" } | { at: "key"; provider: ProviderRow } | { at: "found"; provider: ProviderRow } | { at: "browser"; provider: ProviderRow } | { at: "model"; provider: ProviderRow };

export function Setup() {
  const state = useApp((s) => s.account);
  const [step, setStep] = useState<Step>({ at: "provider" });
  const [trouble, setTrouble] = useState("");
  const go = (next: Step) => {
    setTrouble("");
    setStep(next);
  };
  const run = async (work: Promise<unknown>, then: () => void) => {
    setTrouble("");
    try {
      await work;
      then();
    } catch (e) {
      setTrouble(errorText(e));
    }
  };
  const pick = (provider: ProviderRow) => {
    // A sign-in that another program made is never used without saying so.
    if (provider.ready && provider.borrowedFrom) return go({ at: "found", provider });
    if (provider.ready) return go({ at: "model", provider });
    if (provider.signIn === "key") return go({ at: "key", provider });
    if (provider.signIn === "browser") return startSignIn(provider);
    setTrouble(`${provider.name} is not running on this computer. Start it, then choose it again.`);
    void refreshAccount();
  };
  const toModel = (provider: ProviderRow) => void refreshAccount().then(() => go({ at: "model", provider }));
  const startSignIn = (provider: ProviderRow) => {
    useApp.setState({ signInUrl: "" });
    go({ at: "browser", provider });
    // A plan that shows a code only opens the page here; the person pastes the code to finish. The rest finishes on its own.
    if (provider.needsCode) return void run(account("signIn", { provider: provider.id }), () => {});
    void run(account("signIn", { provider: provider.id }), () => toModel(provider));
  };
  const leaveSignIn = () => {
    void account("cancelSignIn").catch(() => {});
    useApp.setState({ signInUrl: "" });
    go({ at: "provider" });
  };
  return (
    <main className="setup">
      <div>
        {step.at === "provider" && (
          <>
            <h1>Which model should Keyser use?</h1>
            <p>Pick who you have an account or a key with. Your key stays on this computer.</p>
            {!state ? <p>Looking for keys on this computer…</p> : (
              <div className="choices" onKeyDown={arrows}>
                {state.providers.map((p, i) => <button key={p.id} className="choice" autoFocus={i === 0} onClick={() => pick(p)}><span>{p.name}</span><span className="dim">{p.note}</span></button>)}
              </div>
            )}
          </>
        )}
        {step.at === "key" && <KeyForm provider={step.provider} onBack={() => go({ at: "provider" })} onSave={(key) => run(account("saveKey", { provider: step.provider.id, key }), () => {
          void refreshAccount();
          go({ at: "model", provider: step.provider });
        })} />}
        {step.at === "found" && (
          <>
            <h1>{step.provider.borrowedFrom} is already signed in</h1>
            <p>{step.provider.borrowedFrom} on this computer is signed in to a Claude plan, and Keyser can use that sign-in. Nothing opens in your browser. You can also sign in with another account, which Keyser then uses instead.</p>
            <div className="choices" onKeyDown={arrows}>
              <button className="choice" autoFocus onClick={() => go({ at: "model", provider: step.provider })}><span>Continue with the {step.provider.borrowedFrom} sign-in</span></button>
              <button className="choice" onClick={() => startSignIn(step.provider)}><span>Sign in with a different account</span><span className="dim">opens your browser</span></button>
            </div>
          </>
        )}
        {step.at === "browser" && <BrowserStep provider={step.provider} onCode={(code) => run(account("submitCode", { code }), () => toModel(step.provider))} />}
        {step.at === "model" && <ModelList provider={step.provider} onUse={(model) => run(account("useModel", { model }), () => void finishSetup())} onTrouble={setTrouble} />}
        {trouble && <div className="trouble" role="alert">{trouble}</div>}
        <div className="foot">
          {step.at === "browser" && <button className="button" onClick={leaveSignIn}>Back</button>}
          {step.at === "found" && <button className="button" onClick={() => go({ at: "provider" })}>Back</button>}
          {step.at === "model" && <button className="button" onClick={() => go({ at: "provider" })}>Back</button>}
          {step.at === "model" && step.provider.signIn === "key" && <button className="button" onClick={() => go({ at: "key", provider: step.provider })}>Change the key</button>}
          {step.at === "provider" && state?.model && <button className="button" onClick={() => useApp.setState({ setup: false })}>Cancel</button>}
        </div>
      </div>
    </main>
  );
}

function BrowserStep({ provider, onCode }: { provider: ProviderRow; onCode: (code: string) => void }) {
  const url = useApp((s) => s.signInUrl);
  return (
    <>
      <h1>Sign in with your browser</h1>
      <p>Keyser has opened the sign-in for {provider.name} in your browser.{provider.needsCode ? " Approve it there, then paste the code it shows below." : " Come back here once you have signed in."}</p>
      {url && <p className="dim">If it did not open, use <a href={url} onClick={(e) => { e.preventDefault(); void window.keyser.call("openLink", { url }); }}>this link</a>.</p>}
      {provider.about?.map((line, i) => <p key={i} className="dim">{line}</p>)}
      {provider.needsCode && <CodeForm onCode={onCode} />}
    </>
  );
}

function CodeForm({ onCode }: { onCode: (code: string) => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form style={{ marginTop: 14 }} onSubmit={(e) => {
      e.preventDefault();
      setBusy(true);
      Promise.resolve(onCode(code.trim())).finally(() => setBusy(false));
    }}>
      <input className="field mono" autoFocus autoComplete="off" aria-label="Authorization code" placeholder="Paste the code here" value={code} onChange={(e) => setCode(e.target.value)} />
      <div className="foot"><button className="button main" disabled={!code.trim() || busy}>{busy ? "Signing in…" : "Finish signing in"}</button></div>
    </form>
  );
}

function KeyForm({ provider, onSave, onBack }: { provider: ProviderRow; onSave: (key: string) => Promise<void>; onBack: () => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      setBusy(true);
      void onSave(key).finally(() => setBusy(false));
    }}>
      <h1>Paste your {provider.name} key</h1>
      <p>{provider.keyPage ? <>You can make one at <a href={provider.keyPage} onClick={(e) => {
        e.preventDefault();
        void window.keyser.call("openLink", { url: provider.keyPage! });
      }}>{provider.keyPage.replace("https://", "")}</a>. </> : null}Keyser checks it with {provider.name} before saving it.</p>
      <input className="field mono" type="password" autoFocus autoComplete="off" aria-label="API key" value={key} onChange={(e) => setKey(e.target.value)} />
      <div className="foot"><button className="button main" disabled={!key.trim() || busy}>{busy ? "Checking…" : "Save key"}</button><button type="button" className="button" onClick={onBack}>Back</button></div>
    </form>
  );
}

function ModelList({ provider, onUse, onTrouble }: { provider: ProviderRow; onUse: (model: string) => Promise<void>; onTrouble: (text: string) => void }) {
  const [models, setModels] = useState<string[]>();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState("");
  useEffect(() => {
    let current = true;
    void account("models", { provider: provider.id }).then((m) => current && setModels(m), (e) => {
      if (!current) return;
      setModels([]);
      onTrouble(errorText(e));
    });
    return () => void (current = false);
  }, [provider.id]);
  const shown = (models ?? []).filter((m) => m.toLowerCase().includes(query.toLowerCase()));
  const use = (model: string) => {
    setBusy(model);
    void onUse(`${provider.id}/${model}`).finally(() => setBusy(""));
  };
  return (
    <>
      <h1>Choose a model</h1>
      <p>{busy ? `Sending ${busy} a short test message…` : `These are the models ${provider.name} offers you. You can change this at any time.`}</p>
      <form onSubmit={(e) => {
        e.preventDefault();
        const model = shown[0] ?? query.trim();
        if (model) use(model);
      }}><input className="field" autoFocus placeholder="Find a model" value={query} disabled={Boolean(busy)} onChange={(e) => setQuery(e.target.value)} style={{ marginBottom: 8 }} /></form>
      <div className="choices" onKeyDown={arrows}>
        {!models && <div className="choice dim">Asking {provider.name}…</div>}
        {shown.map((m) => <button key={m} className="choice" disabled={Boolean(busy)} onClick={() => use(m)}>{m}</button>)}
        {models && !shown.length && (query.trim() ? <button className="choice" disabled={Boolean(busy)} onClick={() => use(query.trim())}>Use "{query.trim()}"</button> : <div className="choice dim">Type the model's name.</div>)}
      </div>
    </>
  );
}
