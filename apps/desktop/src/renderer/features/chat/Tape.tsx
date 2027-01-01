// Where the time of an answer went: one coloured piece for each step, and the model's own time in between.
import { Play, Stop } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import { tape, type Turn } from "@/state/transcript.ts";

const NAMES = { read: "Reading", edit: "Changing files", run: "Commands", web: "The web", other: "Other steps", think: "The model" };
const short = (seconds: number) => (seconds < 10 ? `${seconds.toFixed(1)}s` : seconds < 60 ? `${Math.round(seconds)}s` : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`);

/**
 * Pointing at a piece of the strip lights the step it stands for in the list below, and a click brings that step into
 * view. The list may be folded away, and then there is nothing to light.
 */
function point(n: number) {
  const row = (from: Element) => from.closest(".turn")?.querySelector(`[data-step="${n}"]`);
  return {
    onPointerEnter: (e: React.PointerEvent) => row(e.currentTarget)?.classList.add("pointed"),
    onPointerLeave: (e: React.PointerEvent) => row(e.currentTarget)?.classList.remove("pointed"),
    onClick: (e: React.MouseEvent) => row(e.currentTarget)?.scrollIntoView({ block: "center", behavior: "smooth" }),
  };
}

/** `live` while the work goes on: then the strip grows with the clock. */
export function Tape({ turn, live, replaying, onReplay }: { turn: Turn; live: boolean; /** The number of the step being played again. */ replaying?: number | undefined; onReplay?: (() => void) | undefined }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!live) return;
    // Once a second is enough to see it grow, and leaves the machine alone in between.
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  const { parts, model, tools } = useMemo(() => tape(turn, live ? now : (turn.ended ?? now)), [turn, live, now]);
  if (!parts.length || (!live && parts.length < 2)) return null;
  return (
    <div className={`tape${live ? " live" : ""}${replaying !== undefined ? " replaying" : ""}`}>
      <div className="strip" role="img" aria-label={`The model took ${short(model)}, the steps ${short(tools)}`}>
        {parts.map((p, i) => <i key={i} className={`k-${p.kind}${(live && i === parts.length - 1) || (p.step && p.step.n === replaying) ? " now ambient" : ""}`} style={{ flexGrow: Math.max(p.size, 0.004) }} data-tip={`${p.step ? `${p.step.verb} ${p.step.what}`.slice(0, 70) : NAMES.think} · ${short(p.seconds)}`} {...(p.step ? point(p.step.n) : {})} />)}
      </div>
      <div className="legend"><span><i className="k-think" />Model {short(model)}</span><span><i className="k-run" />Steps {short(tools)}</span></div>
      {onReplay && <button className="replay" aria-pressed={replaying !== undefined} data-tip={replaying !== undefined ? "Stop playing" : "Play the work again, step by step"} onClick={onReplay}>{replaying !== undefined ? <Stop size={12} weight="fill" /> : <Play size={12} weight="fill" />}{replaying !== undefined ? "Stop" : "Replay"}</button>}
    </div>
  );
}
