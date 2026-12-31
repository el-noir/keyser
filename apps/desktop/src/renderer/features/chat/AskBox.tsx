// The agent has stopped and needs an answer. Nothing happens until there is one.
import { useEffect, useRef } from "react";
import type { AskView } from "@protocol/messages.ts";
import { DiffLines } from "@/components/DiffLines.tsx";
import { arrows } from "@/lib/keys.ts";
import { useApp } from "@/state/app.ts";
import { answer, type Chat } from "@/state/chats.ts";

const YES: Record<AskView["kind"], string> = { command: "Run it", change: "Make the change", note: "Remember it", outside: "Use it", site: "Open it", question: "" };
const SESSION: Partial<Record<AskView["kind"], string>> = { command: "Yes, for all commands in this chat", change: "Yes, for all changes in this chat" };

export function AskBox({ chat, view, typedAt }: { chat: Chat; view: AskView; typedAt: React.RefObject<number> }) {
  const ref = useRef<HTMLDivElement>(null);
  const root = useApp((s) => s.project?.root);
  const reply = (choice: "yes" | "remember" | "session" | "no") => void answer(chat, view.id, { choice });
  // Someone in the middle of typing must not say yes with their next Enter.
  useEffect(() => {
    if (chat.draft) return;
    const look = () => {
      if (document.activeElement?.closest("[data-tabset], .menu, .veil")) return;
      ref.current?.querySelector("button")?.focus();
    };
    const wait = 1200 - (Date.now() - typedAt.current);
    if (wait <= 0) return look();
    const timer = setTimeout(look, wait);
    return () => clearTimeout(timer);
  }, [view.id, chat.draft === ""]);
  const question = view.kind === "question";
  return (
    <section className="card ask" role="group" aria-label={view.title} onKeyDown={(e) => {
      // An Enter that is still held down from the last question does not answer this one.
      if (e.key === "Enter" && e.repeat) e.preventDefault();
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (!question) reply("no");
    }}>
      <header><b>{view.title}</b>{view.kind === "command" && <span className="dim cut" title={root}>in {root}</span>}</header>
      <div className={`body${question || view.kind === "note" ? " words" : ""}`}>{view.body}</div>
      {view.diff && view.diff.length > 0 && <DiffLines runs={[view.diff]} path={view.body} />}
      {view.plain.map((line) => <div key={line} className="plain">{line}</div>)}
      {view.why && <div className="plain">{view.why}</div>}
      <div ref={ref} className={`answers${question ? " tall" : ""}`} onKeyDown={arrows}>
        {question ? view.options.map((o) => <button key={o} className="button" onClick={() => void answer(chat, view.id, { choice: "option", text: o })}>{o}</button>) : (
          <>
            <button className="button main" onClick={() => reply("yes")}>{YES[view.kind]}<kbd>Enter</kbd></button>
            {view.remember && <button className="button" onClick={() => reply("remember")}><span className="cut">Always allow {view.remember}</span></button>}
            {view.canStopAsking && SESSION[view.kind] && <button className="button" onClick={() => reply("session")}>{SESSION[view.kind]}</button>}
            <button className="button" onClick={() => reply("no")}>No<kbd>Esc</kbd></button>
          </>
        )}
      </div>
    </section>
  );
}
