// Every message in this chat, as a place to go back to. Going back restores the files as well as the conversation.
import { ArrowBendUpLeft, ClockCounterClockwise, X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { HistoryPoint } from "@protocol/messages.ts";
import { when } from "@/lib/words.ts";
import { attempt, toggleDock, useApp } from "@/state/app.ts";
import { ask, useActiveChat, useChats, type Chat } from "@/state/chats.ts";
import { useFiles } from "@/state/files.ts";
import "./history.css";

export function goBack(chat: Chat, point: HistoryPoint) {
  const act = async () => {
    const back = await attempt(ask(chat, "goBack", { point: point.id }));
    if (!back) return;
    // The message goes back in the box, so it can be said another way.
    useChats.getState().draft(chat.key, back.text);
    useFiles.getState().refresh();
  };
  useApp.setState({ confirm: { title: "Go back to here?", detail: `${point.conversation ? "The files and the conversation" : "The files"} go back to just before you sent "${point.label}". Changes made to those files since then are lost.`, buttons: [{ label: "Go back", act: () => void act() }, { label: "Cancel" }] } });
}

export function HistoryList() {
  const chat = useActiveChat();
  const [found, setFound] = useState<{ points: HistoryPoint[]; note?: string }>({ points: [] });
  const { engine, talk } = chat ?? {};
  const working = talk?.since != null;
  const asking = Boolean(talk?.asks.length);
  useEffect(() => {
    let current = true;
    setFound({ points: [] });
    if (chat?.engine && talk?.status === "ready") void ask(chat, "history").then((h) => current && setFound(h), () => {});
    return () => void (current = false);
  }, [engine, talk?.status, working, talk?.turns.length, talk?.state?.id]);
  return (
    <section className="dock" aria-label="History">
      <div className="head"><b>History</b><span className="space" /><button className="icon-button" aria-label="Close history" data-tip="Hide history" onClick={() => toggleDock("history")}><X size={14} /></button></div>
      <ul className="points">
        {found.points.length > 0 && <li className="now"><div>{asking ? "Waiting for your answer" : working ? "Working" : "Now"}</div></li>}
        {[...found.points].sort((a, b) => b.id - a.id).map((p) => (
          <li key={p.id}>
            <div className="what">{p.label}</div>
            <div className="row"><span>{when(p.time)}</span>{!working && <button data-tip="Puts the files and the conversation back to just before this message" onClick={() => goBack(chat!, p)}><ArrowBendUpLeft size={13} />Go back to here</button>}</div>
          </li>
        ))}
      </ul>
      {!found.points.length && <div className="pane-empty"><ClockCounterClockwise size={30} weight="light" /><h3>No history yet</h3><p>Each message you send becomes a place you can go back to, files and all.</p></div>}
      {found.note && <p className="dim" style={{ padding: "10px 16px" }}>{found.note}</p>}
    </section>
  );
}
