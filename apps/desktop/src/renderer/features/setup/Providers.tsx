// The first choice: who answers. What already works on this computer comes first, then the two ways to connect.
import { CaretDown, CaretRight, CheckCircle } from "@phosphor-icons/react";
import { useState } from "react";
import type { ProviderRow } from "@protocol/messages.ts";
import { arrows } from "@/lib/keys.ts";

/** Key providers fewer people have an account with. They wait behind "More providers" so the list stays short. */
const LESS_COMMON = new Set(["deepseek", "groq", "xai", "mistral", "together", "fireworks", "cerebras"]);

export function Providers({ rows, onPick }: { rows: ProviderRow[] | undefined; onPick: (provider: ProviderRow) => void }) {
  const [more, setMore] = useState(false);
  if (!rows) return <div className="looking"><span className="spinner" />Looking at what is already set up on this computer…</div>;
  const ready = rows.filter((r) => r.ready);
  const waiting = rows.filter((r) => !r.ready);
  const plans = waiting.filter((r) => r.signIn === "browser");
  const keys = waiting.filter((r) => r.signIn === "key");
  const local = waiting.filter((r) => r.signIn === "none");
  const shownKeys = more ? keys : keys.filter((r) => !LESS_COMMON.has(r.id));
  const first = (ready[0] ?? plans[0] ?? keys[0])?.id;
  const row = (p: ProviderRow, hint: string) => (
    <button key={p.id} className="choice" autoFocus={p.id === first} onClick={() => onPick(p)}>
      {p.ready && <CheckCircle size={16} weight="fill" className="added" />}
      <span>{p.name}</span>
      <span className="dim hint">{hint}</span>
      <CaretRight size={12} className="dim go" />
    </button>
  );
  return (
    <div className="groups" onKeyDown={arrows}>
      {ready.length > 0 && (
        <section aria-label="Ready on this computer">
          <h2>Ready on this computer</h2>
          <div className="choices">{ready.map((p) => row(p, p.note))}</div>
        </section>
      )}
      {plans.length > 0 && (
        <section aria-label="Use a plan you already pay for">
          <h2>Use a plan you already pay for</h2>
          <div className="choices">{plans.map((p) => row(p, "sign in with your browser"))}</div>
        </section>
      )}
      {keys.length > 0 && (
        <section aria-label="Use an API key">
          <h2>Use an API key</h2>
          <div className="choices">
            {shownKeys.map((p) => row(p, "paste a key"))}
            {keys.length > shownKeys.length && <button className="choice dim" aria-expanded={false} onClick={() => setMore(true)}><CaretDown size={12} />{keys.length - shownKeys.length} more providers</button>}
          </div>
        </section>
      )}
      {local.length > 0 && (
        <section aria-label="Run a model on this computer">
          <h2>Run a model on this computer</h2>
          <div className="choices">{local.map((p) => row(p, "not running"))}</div>
        </section>
      )}
    </div>
  );
}
