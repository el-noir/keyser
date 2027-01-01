// The small window's whole page: what Keyser is doing, in a space the size of a card, above whatever else is open.
import { ArrowSquareOut, Check, X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { MiniState } from "@shared/api.ts";
import { Mark } from "@/components/Mark.tsx";
import "@/features/chat/chat.css";
import "./mini.css";

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  return <span className="clock mono">{clock(Math.max(0, Math.round((now - since) / 1000)))}</span>;
}

export function Mini() {
  const [state, setState] = useState<MiniState | null>(null);
  useEffect(() => window.keyser.on("mini", ({ state }) => setState(state)), []);
  useEffect(() => {
    if (!state) return;
    const root = document.documentElement;
    root.dataset.theme = state.dark ? "dark" : "light";
    root.dataset.accent = state.accent;
    root.dataset.motion = state.motion;
    root.dataset.window = "mini";
    document.title = "Keyser, small window";
  }, [state]);
  if (!state) return null;
  const { phase } = state;
  const front = () => void window.keyser.call("miniFront");
  return (
    <main className={`mini ambient ${phase} k-${state.kind}`} aria-label="What Keyser is doing now">
      <header>
        <Mark state={phase === "working" ? (state.lines.length || state.subject ? "doing" : "thinking") : phase === "done" ? "done" : "still"} size={18} />
        <span className="doing">
          <span className={phase === "working" ? "shine ambient" : "plain"}>{state.headline}</span>
          {phase === "working" && state.subject && <b className="cut">{state.subject}</b>}
        </span>
        <span className="space" />
        {phase === "working" && state.since !== null && <Clock since={state.since} />}
        <button aria-label="Open Keyser" title="Open Keyser" onClick={front}><ArrowSquareOut size={15} /></button>
        <button aria-label="Close the small window" title="Close" onClick={() => void window.keyser.call("miniClose")}><X size={15} /></button>
      </header>
      <div className="body">
        {phase === "asking" ? (
          <>
            <p className="what">{state.subject}</p>
            <button className="answer" onClick={front}>Answer in Keyser</button>
          </>
        ) : phase === "done" ? (
          <div className="finished"><i className="tick"><Check size={15} weight="bold" /></i><p className="what">{state.subject}</p></div>
        ) : state.lines.length > 0 ? (
          <div className="lines mono" key={state.steps}>
            {state.lines.map((line, i) => <div key={i} className={line.sign === "+" ? "add" : line.sign === "-" ? "del" : line.sign === "$" ? "ran" : ""} style={{ animationDelay: `${i * 70}ms` }}><span>{line.sign === " " ? "" : line.sign}</span>{line.text}</div>)}
          </div>
        ) : phase === "working" ? (
          <div className="dots ambient" aria-hidden><i /><i /><i /></div>
        ) : (
          <p className="what dim">Nothing is running.</p>
        )}
      </div>
      <footer>
        <span className="cut">{state.project}{state.title ? ` · ${state.title}` : ""}</span>
        <span className="space" />
        {state.steps > 0 && <span>{state.steps === 1 ? "1 step" : `${state.steps} steps`}</span>}
      </footer>
      <i className="sweep ambient" aria-hidden />
    </main>
  );
}
