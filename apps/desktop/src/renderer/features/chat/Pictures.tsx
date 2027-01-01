// The pictures the agent's steps came back with, such as a screenshot of a web page, where the person sees them
// without opening a step.
import { ArrowsOut, X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { Step } from "@protocol/messages.ts";

/** Only what a browser draws safely as a picture. */
const KINDS = /^image\/(png|jpeg|gif|webp)$/;

export interface Picture {
  key: string;
  src: string;
  /** What it shows, in a few words. */
  title: string;
}

export function picturesOf(steps: Step[]): Picture[] {
  return steps.flatMap((step) => (step.pictures ?? []).filter((p) => KINDS.test(p.mime)).map((p, i) => {
    const page = step.tool === "browser" ? /A picture of (\S+)/.exec(step.output ?? "")?.[1] : undefined;
    let title = step.what;
    try {
      if (page) title = `Screenshot of ${new URL(page).host || page}`;
    } catch {
      title = "Screenshot";
    }
    return { key: `${step.n}:${i}`, src: `data:${p.mime};base64,${p.data}`, title };
  }));
}

export function Pictures({ pictures }: { pictures: Picture[] }) {
  const [big, setBig] = useState<Picture>();
  useEffect(() => {
    if (!big) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setBig(undefined);
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [big]);
  if (!pictures.length) return null;
  return (
    <div className={`pictures${pictures.length > 1 ? " many" : ""}`}>
      {pictures.map((p) => (
        <figure key={p.key}>
          <button aria-label={`${p.title}. Show it larger`} onClick={() => setBig(p)}><img src={p.src} alt={p.title} draggable={false} /><span className="grow" aria-hidden><ArrowsOut size={13} /></span></button>
          <figcaption className="cut">{p.title}</figcaption>
        </figure>
      ))}
      {big && (
        <div className="veil picture-veil" role="dialog" aria-label={big.title} onMouseDown={() => setBig(undefined)}>
          <img src={big.src} alt={big.title} />
          <button className="icon-button" aria-label="Close the picture" onClick={() => setBig(undefined)}><X size={15} /></button>
        </div>
      )}
    </div>
  );
}
