import { Check, Copy } from "@phosphor-icons/react";
import { useEffect, useState, type ReactNode } from "react";

/** Copies, and says so for a moment. With children it is a button with words, without them an icon. */
export function CopyButton({ text, what, children, className }: { text: string | (() => string); what: string; children?: ReactNode; className?: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1600);
    return () => clearTimeout(timer);
  }, [done]);
  const size = children ? 14 : 13;
  return (
    <button className={className ?? (children ? undefined : "icon-button")} aria-label={children ? undefined : `Copy ${what}`} title={children ? undefined : done ? "Copied" : `Copy ${what}`} onClick={(e) => {
      e.stopPropagation();
      void navigator.clipboard.writeText(typeof text === "string" ? text : text()).then(() => setDone(true), () => {});
    }}>{done ? <Check size={size} /> : <Copy size={size} />}{children && (done ? "Copied" : children)}</button>
  );
}
