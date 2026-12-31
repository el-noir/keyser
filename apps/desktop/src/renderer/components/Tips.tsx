// Says what a control is, and its keys, a moment after the pointer rests on it. One for the whole window: anything with
// a `data-tip` gets it, with `data-keys` for a shortcut and `data-tip-side="left"` where below would be off the window.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./controls.css";

/** "Ctrl+T" or "⌘T" as separate keys. */
export const Keys = ({ keys }: { keys: string }) => <span className="keys">{(keys.includes("+") && keys.length > 1 ? keys.split("+") : [...keys]).map((k, i) => <kbd key={i}>{k}</kbd>)}</span>;

interface Tip {
  text: string;
  keys: string;
  side: string;
  box: DOMRect;
}

const WAIT = 450;
/** Moving from one control to the next shows the next tip at once. */
const WARM = 400;

export function Tips() {
  const [tip, setTip] = useState<Tip>();
  const [at, setAt] = useState<{ left: number; top: number }>();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over: Element | null = null;
    let hidden = 0;
    const hide = () => {
      clearTimeout(timer);
      if (over) hidden = Date.now();
      over = null;
      setTip(undefined);
    };
    const show = (el: HTMLElement, wait: number) => {
      over = el;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const text = el.dataset.tip;
        if (el.isConnected && text) setTip({ text, keys: el.dataset.keys ?? "", side: el.dataset.tipSide ?? "", box: el.getBoundingClientRect() });
      }, wait);
    };
    const move = (e: PointerEvent) => {
      const el = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-tip]") : null;
      if (el === over) return;
      hide();
      if (el && e.pointerType !== "touch") show(el, Date.now() - hidden < WARM ? 0 : WAIT);
    };
    const focus = (e: FocusEvent) => {
      const el = e.target instanceof HTMLElement && e.target.matches("[data-tip]:focus-visible") ? e.target : null;
      if (el) show(el, WAIT);
    };
    const events: [string, EventListener][] = [["pointerover", move as EventListener], ["pointerdown", hide], ["keydown", hide], ["wheel", hide], ["blur", hide], ["focusin", focus as EventListener], ["focusout", hide]];
    for (const [name, act] of events) addEventListener(name, act, true);
    document.documentElement.addEventListener("pointerleave", hide);
    return () => {
      for (const [name, act] of events) removeEventListener(name, act, true);
      document.documentElement.removeEventListener("pointerleave", hide);
      clearTimeout(timer);
    };
  }, []);
  useLayoutEffect(() => {
    if (!tip || !ref.current) return setAt(undefined);
    const { width, height } = ref.current.getBoundingClientRect();
    const { box, side } = tip;
    const fit = (n: number, size: number, most: number) => Math.max(6, Math.min(n, most - size - 6));
    if (side === "left") return setAt({ left: fit(box.left - width - 8, width, innerWidth), top: fit(box.top + (box.height - height) / 2, height, innerHeight) });
    const below = box.bottom + 7;
    setAt({ left: fit(box.left + (box.width - width) / 2, width, innerWidth), top: side === "up" || below + height > innerHeight - 6 ? box.top - height - 7 : below });
  }, [tip]);
  if (!tip) return null;
  return <div ref={ref} className="tip" role="tooltip" style={at ?? { left: 0, top: 0, visibility: "hidden" }}><span className="cut">{tip.text}</span>{tip.keys && <Keys keys={tip.keys} />}</div>;
}
