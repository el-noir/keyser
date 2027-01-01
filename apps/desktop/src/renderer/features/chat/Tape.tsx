// Where the time of an answer went: one coloured piece for each step, and the model's own time in between.
import { useEffect, useMemo, useState } from "react";
import { tape, type Turn } from "@/state/transcript.ts";

const NAMES = { read: "Reading", edit: "Changing files", run: "Commands", web: "The web", other: "Other steps", think: "The model" };
const short = (seconds: number) => (seconds < 10 ? `${seconds.toFixed(1)}s` : seconds < 60 ? `${Math.round(seconds)}s` : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`);

/** `live` while the work goes on: then the strip grows with the clock. */
export function Tape({ turn, live }: { turn: Turn; live: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [live]);
  const { parts, model, tools } = useMemo(() => tape(turn, live ? now : (turn.ended ?? now)), [turn, live, now]);
  if (!parts.length || (!live && parts.length < 2)) return null;
  return (
    <div className={`tape${live ? " live" : ""}`} role="img" aria-label={`The model took ${short(model)}, the steps ${short(tools)}`}>
      <div className="strip">
        {parts.map((p, i) => <i key={i} className={`k-${p.kind}${live && i === parts.length - 1 ? " now ambient" : ""}`} style={{ flexGrow: Math.max(p.size, 0.004) }} data-tip={`${p.step ? `${p.step.verb} ${p.step.what}`.slice(0, 70) : NAMES.think} · ${short(p.seconds)}`} />)}
      </div>
      <div className="legend"><span><i className="k-think" />Model {short(model)}</span><span><i className="k-run" />Steps {short(tools)}</span></div>
    </div>
  );
}
