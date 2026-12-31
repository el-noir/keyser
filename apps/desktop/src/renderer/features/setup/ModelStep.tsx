import { useEffect, useState } from "react";
import type { ProviderRow } from "@protocol/messages.ts";
import { arrows } from "@/lib/keys.ts";
import { errorText } from "@/lib/words.ts";
import { account } from "@/state/app.ts";
import { suggested } from "./suggest.ts";

export interface Chosen {
  /** With its provider in front, as it is saved. */
  model: string;
  /** How long the test message took, or null when the model was kept without one that worked. */
  seconds: number | null;
}

export function ModelStep({ provider, onDone, onBack, onChangeKey }: { provider: ProviderRow; onDone: (chosen: Chosen) => void; onBack: () => void; onChangeKey?: () => void }) {
  const [models, setModels] = useState<string[]>();
  const [listTrouble, setListTrouble] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState<{ model: string; why: string }>();
  useEffect(() => {
    let current = true;
    void account("models", { provider: provider.id }).then((m) => current && setModels(m), (e) => {
      if (!current) return;
      setModels([]);
      setListTrouble(errorText(e));
    });
    return () => void (current = false);
  }, [provider.id]);

  const use = async (model: string, untested = false) => {
    setBusy(model);
    setFailed(undefined);
    const started = performance.now();
    try {
      await account("useModel", { model: `${provider.id}/${model}`, ...(untested ? { untested } : {}) });
      onDone({ model: `${provider.id}/${model}`, seconds: untested ? null : (performance.now() - started) / 1000 });
    } catch (e) {
      setFailed({ model, why: errorText(e) });
      setBusy("");
    }
  };

  const all = models ?? [];
  const typed = query.trim();
  const found = all.filter((m) => m.toLowerCase().includes(typed.toLowerCase()));
  const top = typed ? [] : suggested(provider.id, all);
  const rest = found.filter((m) => !top.includes(m));
  const row = (m: string, first: boolean) => (
    <button key={m} className="choice" autoFocus={first && !typed} disabled={Boolean(busy)} onClick={() => void use(m)}>
      <span className="mono">{m}</span>
      {busy === m && <span className="dim hint"><span className="spinner" />sending a test message</span>}
    </button>
  );
  return (
    <>
      <h1>Choose a model</h1>
      <p>Keyser sends it one short test message, so you know it answers before you start. You can change the model at any time.</p>
      {failed && (
        <div className="trouble" role="alert">
          <div><b>{failed.model} did not pass the test.</b> {failed.why}</div>
          <div className="foot">
            <button className="button" onClick={() => void use(failed.model)}>Try again</button>
            <button className="button" onClick={() => void use(failed.model, true)}>Use it anyway</button>
          </div>
        </div>
      )}
      {listTrouble && !failed && <div className="trouble" role="alert">{listTrouble} You can still type the model's name.</div>}
      {!models ? <div className="looking"><span className="spinner" />Asking {provider.name} which models you can use…</div> : (
        <div className="groups" onKeyDown={arrows}>
          {top.length > 0 && (
            <section aria-label="Suggested">
              <h2>Suggested</h2>
              <div className="choices">{top.map((m, i) => row(m, i === 0))}</div>
            </section>
          )}
          <section aria-label="All models">
            {top.length > 0 && <h2>All {all.length} models</h2>}
            <form onSubmit={(e) => {
              e.preventDefault();
              const model = found[0] ?? typed;
              if (model && !busy) void use(model);
            }}><input className="field" autoFocus={!top.length} aria-label="Find a model" placeholder={all.length ? "Find a model" : "Type the model's name"} value={query} disabled={Boolean(busy)} onChange={(e) => setQuery(e.target.value)} /></form>
            {(rest.length > 0 || typed) && (
              <div className="choices list">
                {rest.map((m, i) => row(m, i === 0 && !top.length && false))}
                {!found.length && typed && <button className="choice" disabled={Boolean(busy)} onClick={() => void use(typed)}>Use "{typed}"{busy === typed && <span className="dim hint"><span className="spinner" />sending a test message</span>}</button>}
              </div>
            )}
          </section>
        </div>
      )}
      <div className="foot">
        <button className="button" disabled={Boolean(busy)} onClick={onBack}>Back</button>
        {onChangeKey && <button className="button" disabled={Boolean(busy)} onClick={onChangeKey}>Change the key</button>}
      </div>
    </>
  );
}
