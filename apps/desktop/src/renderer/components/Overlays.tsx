// The one question and the one message that can appear over the whole window.
import { X } from "@phosphor-icons/react";
import { useEffect, useRef } from "react";
import { arrows } from "@/lib/keys.ts";
import { useApp } from "@/state/app.ts";
import { Tips } from "./Tips.tsx";
import "./controls.css";

export function Overlays() {
  const { confirm, message } = useApp();
  return (
    <>
      {confirm && <Question key={confirm.title} />}
      {message && <div key={message} className="message" role="status"><span>{message}</span><button className="icon-button" aria-label="Close this message" onClick={() => useApp.setState({ message: "" })}><X size={12} /></button></div>}
      <Tips />
    </>
  );
}

function Question() {
  const { title, detail, buttons } = useApp((s) => s.confirm)!;
  const ref = useRef<HTMLDivElement>(null);
  const close = () => useApp.setState({ confirm: null });
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("button:last-child")?.focus();
    return () => before?.focus?.();
  }, []);
  return (
    <div className="veil" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key === "Escape") close();
    }}>
      <section className="dialog" role="alertdialog" aria-label={title}>
        <h2>{title}</h2>
        <p>{detail}</p>
        <div ref={ref} onKeyDown={arrows}>
          {buttons.map((b, i) => <button key={b.label} className={`button${i === 0 ? " main" : ""}`} onClick={() => {
            close();
            b.act?.();
          }}>{b.label}</button>)}
        </div>
      </section>
    </div>
  );
}
