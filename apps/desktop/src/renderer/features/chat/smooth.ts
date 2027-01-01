import { useEffect, useRef, useState } from "react";

/** Most characters shown at once while catching up, so a large piece flows in and does not jump. */
export const nextLength = (shown: number, whole: number) => Math.min(whole, shown + Math.max(2, Math.ceil((whole - shown) / 9)));

/**
 * Text that arrives in lumps, shown as a steady flow: while `live`, a few characters are added each frame until what is
 * shown has caught up with what has arrived. Text that is not being written is shown whole at once.
 */
export function useSmooth(text: string, live: boolean): string {
  const [shown, setShown] = useState(live ? 0 : text.length);
  const still = typeof matchMedia !== "undefined" && (matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "off");
  const frame = useRef(0);
  useEffect(() => {
    if (!live || still || shown >= text.length) return;
    // Every other frame is plenty for the eye, and halves the work of drawing the text again.
    let skip = false;
    const step = () => {
      skip = !skip;
      if (skip) return void (frame.current = requestAnimationFrame(step));
      setShown((n) => nextLength(n, text.length));
    };
    frame.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame.current);
  }, [live, still, text.length, shown]);
  return live && !still ? text.slice(0, Math.max(shown, 0)) : text;
}
