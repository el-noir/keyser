// The agent has stopped and needs an answer. Nothing happens until there is one.
import { BookmarkSimple, FolderOpen, Globe, PencilSimple, Question, TerminalWindow, Warning, type Icon } from "@phosphor-icons/react";
import { useEffect, useRef } from "react";
import type { AskView } from "@protocol/messages.ts";
import { DiffLines } from "@/components/DiffLines.tsx";
import { FileIcon } from "@/components/FileIcon.tsx";
import { arrows } from "@/lib/keys.ts";
import { folderOf, nameOf } from "@/lib/words.ts";
import { useApp } from "@/state/app.ts";
import { answer, type Chat } from "@/state/chats.ts";
import { CopyButton } from "./CopyButton.tsx";

const YES: Record<AskView["kind"], string> = { command: "Run it", change: "Make the change", note: "Remember it", outside: "Use it", site: "Open it", question: "" };
const SESSION: Partial<Record<AskView["kind"], string>> = { command: "Yes, for all commands in this chat", change: "Yes, for all changes in this chat" };
const ICONS: Record<AskView["kind"], Icon> = { command: TerminalWindow, change: PencilSimple, note: BookmarkSimple, outside: FolderOpen, site: Globe, question: Question };

export function AskBox({ chat, view, typedAt, waiting }: { chat: Chat; view: AskView; typedAt: React.RefObject<number>; waiting: number }) {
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
  const Mark = ICONS[view.kind];
  const change = view.kind === "change" && view.diff && view.diff.length > 0;
  const added = view.diff?.filter((d) => d.sign === "+").length ?? 0;
  const removed = view.diff?.filter((d) => d.sign === "-").length ?? 0;
  return (
    <section className={`card ask ${view.kind}`} role="group" aria-label={view.title} onKeyDown={(e) => {
      // An Enter that is still held down from the last question does not answer this one.
      if (e.key === "Enter" && e.repeat) e.preventDefault();
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (!question) reply("no");
    }}>
      <header>
        <span className="mark"><Mark size={15} /></span>
        <b>{view.title}</b>
        {view.kind === "command" && <span className="dim cut where" title={root}>in {root}</span>}
        {waiting > 0 && <span className="queue">{waiting} more waiting</span>}
      </header>
      {question || view.kind === "note" ? <div className="body words">{view.body}</div>
        : change ? <div className="file"><FileIcon name={nameOf(view.body)} /><b>{nameOf(view.body.replaceAll("\\", "/"))}</b><span className="dim cut">{folderOf(view.body.replaceAll("\\", "/"))}</span><span className="space" /><span className="mono">{added > 0 && <span className="added">+{added}</span>}{removed > 0 && <span className="removed"> −{removed}</span>}</span></div>
        : <div className="body">{view.kind === "command" && <span className="prompt">$</span>}<span>{view.body}</span><CopyButton text={view.body} what={view.kind === "command" ? "this command" : "this"} /></div>}
      {view.diff && view.diff.length > 0 && <DiffLines runs={[view.diff]} path={view.body} />}
      {(view.plain.length > 0 || view.why) && (
        <ul className="plain">
          {view.plain.map((line) => {
            const careful = /^careful:\s*/i.exec(line);
            return <li key={line} className={careful ? "careful" : ""}>{careful ? <><Warning size={14} weight="fill" /><span>{line.slice(careful[0].length)}</span></> : <span>{line}</span>}</li>;
          })}
          {view.why && <li><span>{view.why}</span></li>}
        </ul>
      )}
      <div ref={ref} className={`answers${question ? " tall" : ""}`} onKeyDown={arrows}>
        {question ? view.options.map((o, i) => <button key={o} className="option" onClick={() => void answer(chat, view.id, { choice: "option", text: o })}><i>{i + 1}</i><span>{o}</span><kbd>Enter</kbd></button>) : (
          <>
            <button className="button main" onClick={() => reply("yes")}>{YES[view.kind]}<kbd>Enter</kbd></button>
            {view.remember && <button className="button" onClick={() => reply("remember")}><span className="cut">Always allow {view.remember}</span></button>}
            {view.canStopAsking && SESSION[view.kind] && <button className="button" onClick={() => reply("session")}>{SESSION[view.kind]}</button>}
            <button className="button" onClick={() => reply("no")}>No<kbd>Esc</kbd></button>
          </>
        )}
      </div>
      {question && view.options.length > 1 && <div className="hint">Arrow keys to move, Enter to choose, or write your own answer below.</div>}
    </section>
  );
}
