import { Check } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { arrows } from "@/lib/keys.ts";
import { Keys } from "./Tips.tsx";
import "./controls.css";

export type MenuItem =
  | { label: string; detail?: string; icon?: ReactNode; chosen?: boolean; danger?: boolean; keys?: string; act: () => void }
  | { title: string }
  | "line";

export interface MenuPlace {
  x: number;
  y: number;
  /** Opens upwards from y instead of downwards. */
  up?: boolean;
}

/** A list of choices. Arrow keys move, Enter chooses, Escape closes and gives the focus back. */
export function Menu({ items, place, search, onClose }: { items: MenuItem[]; place: MenuPlace; search?: string; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const before = useRef(document.activeElement as HTMLElement | null);
  const [query, setQuery] = useState("");
  /** Gives the focus back first, so that what was chosen can take it. */
  const close = () => {
    before.current?.focus?.();
    onClose();
  };
  const [at, setAt] = useState<{ left: number; top: number }>();
  const shown = query ? items.filter((i) => typeof i === "object" && "act" in i && i.label.toLowerCase().includes(query.toLowerCase())) : items;

  useLayoutEffect(() => {
    const box = ref.current!.getBoundingClientRect();
    setAt({ left: Math.max(8, Math.min(place.x, innerWidth - box.width - 8)), top: Math.max(8, place.up ? place.y - box.height : Math.min(place.y, innerHeight - box.height - 8)) });
  }, [place, items.length]);

  useEffect(() => {
    (ref.current?.querySelector<HTMLElement>("input") ?? ref.current?.querySelector<HTMLElement>("[data-chosen]") ?? ref.current?.querySelector<HTMLElement>("button"))?.focus();
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    // The focus can be somewhere else by now, and Escape must still close what is in the way.
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || ref.current?.contains(e.target as Node)) return;
      e.stopPropagation();
      onClose();
    };
    addEventListener("mousedown", away, true);
    addEventListener("keydown", escape, true);
    addEventListener("blur", onClose);
    addEventListener("resize", onClose);
    return () => {
      removeEventListener("mousedown", away, true);
      removeEventListener("keydown", escape, true);
      removeEventListener("blur", onClose);
      removeEventListener("resize", onClose);
    };
  }, []);

  return createPortal(
    <div ref={ref} className={`menu${place.up ? " up" : ""}`} role="menu" style={at ?? { left: 0, top: 0, visibility: "hidden" }} onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key === "Escape") close();
      else if (e.target instanceof HTMLInputElement && (e.key === "ArrowDown" || e.key === "Enter")) {
        const first = ref.current!.querySelector<HTMLElement>("button");
        if (e.key === "Enter") first?.click();
        else first?.focus();
        e.preventDefault();
      } else if (e.key.length === 1 && !search && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // A letter goes to the next choice that starts with it.
        const all = [...ref.current!.querySelectorAll<HTMLElement>("button")];
        const from = all.indexOf(document.activeElement as HTMLElement);
        [...all.slice(from + 1), ...all.slice(0, from + 1)].find((b) => b.textContent?.trim().toLowerCase().startsWith(e.key.toLowerCase()))?.focus();
      } else arrows(e);
    }}>
      {search && <input className="field" placeholder={search} value={query} onChange={(e) => setQuery(e.target.value)} />}
      {shown.map((item, i) =>
        item === "line" ? <div key={i} className="menu-line" /> : "title" in item ? <div key={i} className="menu-title">{item.title}</div> : (
          <button key={i} role="menuitem" className={`menu-item${item.danger ? " danger" : ""}`} data-chosen={item.chosen || undefined} onClick={() => {
            close();
            item.act();
          }}>
            {item.icon}
            <span className="cut">{item.label}{item.detail && <small style={{ whiteSpace: "normal" }}>{item.detail}</small>}</span>
            {item.keys && <Keys keys={item.keys} />}
            {item.chosen && <Check className="tick" size={14} />}
          </button>
        ))}
      {query && !shown.length && <div className="menu-title">Nothing matches.</div>}
    </div>,
    document.body,
  );
}

/** A button that opens a menu above or below itself. */
export function MenuButton({ items, up, search, className, label, children, onOpen }: { items: MenuItem[]; up?: boolean; search?: string; className?: string; label?: string; children: ReactNode; onOpen?: () => void }) {
  const [place, setPlace] = useState<MenuPlace>();
  return (
    <>
      <button className={className} aria-label={label} aria-haspopup="menu" aria-expanded={Boolean(place)} onClick={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        onOpen?.();
        setPlace({ x: box.left, y: up ? box.top - 6 : box.bottom + 6, ...(up ? { up } : {}) });
      }}>{children}</button>
      {place && <Menu items={items} place={place} {...(search ? { search } : {})} onClose={() => setPlace(undefined)} />}
    </>
  );
}
