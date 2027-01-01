// The small window's whole page: what Keyser is doing, in a space the size of a card, above whatever else is open.
import { ArrowSquareOut, ArrowUp, Check, SealCheck, X } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MiniState } from "@shared/api.ts";
import { Mark } from "@/components/Mark.tsx";
import { Shine } from "@/components/Shine.tsx";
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

/** How long the answers stay unarmed after a question appears, so a click meant for what was there before does not land on them. */
const ARM = 700;

/**
 * A question that waits. A yes or no can be given here only when it is the kind that can be judged from its words, and
 * all of those words fit in the window. Otherwise the main window is the place to answer.
 */
function Asking({ state, front }: { state: MiniState; front: () => void }) {
  const text = useRef<HTMLParagraphElement>(null);
  const [fits, setFits] = useState(false);
  const [armed, setArmed] = useState(false);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const ask = state.ask;
  useLayoutEffect(() => {
    const box = text.current;
    if (!box) return;
    // Measured again whenever the text could have wrapped anew: another size, or the letters arriving late.
    // The words are measured themselves, as they lie: all of them must end inside the box that shows them.
    const measure = () => {
      const words = document.createRange();
      words.selectNodeContents(box);
      const [inner, outer] = [words.getBoundingClientRect(), box.getBoundingClientRect()];
      setFits(inner.height > 0 && inner.bottom <= outer.bottom + 0.5 && inner.right <= outer.right + 0.5);
    };
    setFits(false);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    void document.fonts.ready.then(measure);
    return () => watch.disconnect();
  }, [state.chat, ask?.id, ask?.body, ask?.quick]);
  useEffect(() => {
    setArmed(false);
    setSent(false);
    setFailed(false);
    const timer = setTimeout(() => setArmed(true), ARM);
    return () => clearTimeout(timer);
  }, [state.chat, ask?.id, ask?.body]);
  useEffect(() => {
    if (!sent) return;
    // An answer that went through takes the question away. One that did not is said, and the way back is offered.
    const timer = setTimeout(() => {
      setSent(false);
      setFailed(true);
    }, 5000);
    return () => clearTimeout(timer);
  }, [sent]);
  const reply = (yes: boolean) => {
    if (!ask || sent || !armed) return;
    setSent(true);
    void window.keyser.call("miniAnswer", { chat: state.chat, id: ask.id, body: ask.body, yes }).catch(() => {
      setSent(false);
      setFailed(true);
    });
  };
  const here = !!ask?.quick && fits && !failed;
  return (
    <>
      <p ref={text} className={`what${ask?.quick ? " mono" : ""}`}>{ask?.quick ? ask.body : state.subject}</p>
      <div className="answers">
        {here && <><button className="answer" disabled={sent || !armed} onClick={() => reply(true)}>Yes</button><button className="deny" disabled={sent || !armed} onClick={() => reply(false)}>No</button></>}
        <button className={here ? "deny" : "answer"} onClick={front}>{here ? "Open Keyser" : "Answer in Keyser"}</button>
        {failed && <span className="dim" role="alert">That did not go through.</span>}
      </div>
    </>
  );
}

/** With nothing running, the next piece of work can be asked for from here. */
function Say({ chat, text, setText }: { chat: string; text: string; setText: (text: string) => void }) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const latest = useRef(text);
  latest.current = text;
  const go = () => {
    const words = text.trim();
    if (!words || sending) return;
    setFailed(false);
    setSending(true);
    void window.keyser.call("miniSay", { chat, text: words }).then(
      // What was typed meanwhile is kept.
      () => { if (latest.current.trim() === words) setText(""); },
      () => setFailed(true),
    ).finally(() => setSending(false));
  };
  return (
    <form className="say" onSubmit={(e) => { e.preventDefault(); go(); }}>
      <input aria-label="Ask Keyser" placeholder="Ask Keyser for something…" value={text} maxLength={4000} spellCheck={false} onChange={(e) => setText(e.target.value)} />
      <button type="submit" aria-label="Send" title="Send" disabled={!text.trim() || sending}><ArrowUp size={14} weight="bold" /></button>
      {failed && <p className="what dim" role="alert">That did not go through. Open Keyser to send it.</p>}
    </form>
  );
}

export function Mini() {
  const [state, setState] = useState<MiniState | null>(null);
  // Kept here, so words half typed are still there after Keyser has shown something else in between.
  const [draft, setDraft] = useState("");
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
    <main className={`mini ${phase} k-${state.kind}`} aria-label="What Keyser is doing now">
      <header>
        <Mark state={phase === "working" ? (state.lines.length || state.subject ? "doing" : "thinking") : phase === "done" ? "done" : "still"} size={18} />
        {/* Turned to another chat, the words slide in anew, so the change is seen and not only read. */}
        <span className="doing swap" key={state.chat}>
          {phase === "working" ? <Shine text={state.headline} /> : <span className="plain">{phase === "asking" && state.ask?.quick ? state.ask.title : state.headline}</span>}
          {phase === "working" && state.subject && <b className="cut">{state.subject}</b>}
        </span>
        <span className="space" />
        {phase === "working" && state.since !== null && <Clock since={state.since} />}
        <button aria-label="Open Keyser" title="Open Keyser" onClick={front}><ArrowSquareOut size={15} /></button>
        <button aria-label="Close the small window" title="Close" onClick={() => void window.keyser.call("miniClose")}><X size={15} /></button>
      </header>
      <div className="body">
        {phase === "asking" ? <Asking state={state} front={front} /> : phase === "done" ? (
          <div className="finished"><i className="tick"><Check size={15} weight="bold" /></i>
            <div>
              <p className="what">{state.subject}</p>
              {(state.changed || state.proved) && (
                <p className="sum">
                  {state.proved && <span className="proved"><SealCheck size={13} weight="fill" />Proved</span>}
                  {state.changed && <>{state.changed.files === 1 ? "1 file changed" : `${state.changed.files} files changed`}<b className="add mono">+{state.changed.added}</b><b className="del mono">−{state.changed.removed}</b></>}
                </p>
              )}
            </div>
          </div>
        ) : state.lines.length > 0 ? (
          <div className="lines mono" key={`${state.chat}:${state.steps}`}>
            {state.lines.map((line, i) => <div key={i} className={line.sign === "+" ? "add" : line.sign === "-" ? "del" : line.sign === "$" ? "ran" : ""} style={{ animationDelay: `${i * 70}ms` }}><span>{line.sign === " " ? "" : line.sign}</span>{line.text}</div>)}
          </div>
        ) : phase === "working" ? (
          <div className="dots ambient" aria-hidden><i /><i /><i /></div>
        ) : (
          <Say chat={state.chat} text={draft} setText={setDraft} />
        )}
      </div>
      <footer>
        <span className="cut swap" key={state.chat}>{state.project}{state.title ? ` · ${state.title}` : ""}</span>
        <span className="space" />
        {!!state.others && (state.next
          ? <button className="others" title="Show the next one" onClick={() => void window.keyser.call("miniNext")}>+{state.others} more at work</button>
          : <span className="others">+{state.others} more at work</span>)}
        {state.steps > 0 && <span>{state.steps === 1 ? "1 step" : `${state.steps} steps`}</span>}
      </footer>
      <i className="sweep ambient" aria-hidden />
    </main>
  );
}
