import { ArrowDown, ArrowRight, Bug, CaretRight, Check, Circle, CircleHalf, Compass, Flask } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Mark } from "@/components/Mark.tsx";
import { firstTasks } from "@/features/setup/tasks.ts";
import { when } from "@/lib/words.ts";
import { settleCutOff, useApp } from "@/state/app.ts";
import { useFiles } from "@/state/files.ts";
import { send, useActiveChat, useChats, type Chat } from "@/state/chats.ts";
import type { Talk } from "@/state/transcript.ts";
import { AskBox } from "./AskBox.tsx";
import { Composer } from "./Composer.tsx";
import { useProjectFiles } from "./projectFiles.ts";
import { Said, TurnView } from "./TurnView.tsx";
import "./chat.css";

/** The conversation. `wide` when nothing is open beside it, so lines stay a comfortable length. */
export function ChatView({ wide }: { wide: boolean }) {
  const chat = useActiveChat();
  return chat ? <Conversation key={chat.key} chat={chat} wide={wide} /> : null;
}

function Conversation({ chat, wide }: { chat: Chat; wide: boolean }) {
  const { talk } = chat;
  const scroll = useRef<HTMLDivElement>(null);
  const typedAt = useRef(0);
  /** Follows new text until the person scrolls up to read. */
  const following = useRef(true);
  const [away, setAway] = useState(false);
  const toEnd = () => {
    following.current = true;
    const box = scroll.current;
    if (box) box.scrollTop = box.scrollHeight;
    setAway(false);
  };
  const look = () => requestAnimationFrame(() => {
    const box = scroll.current;
    if (!box) return;
    following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    setAway(!following.current);
  });
  useLayoutEffect(() => {
    if (following.current) toEnd();
  }, [talk]);
  // Code is coloured, and panes are resized, after the text is there.
  useEffect(() => {
    const inner = scroll.current?.firstElementChild;
    if (!inner) return;
    const watch = new ResizeObserver(() => following.current && toEnd());
    watch.observe(inner);
    // The typing box grows and questions appear, which leaves less room for the conversation.
    watch.observe(scroll.current!);
    return () => watch.disconnect();
  }, [talk.turns.length > 0]);
  useEffect(() => toEnd(), [talk.turns.length]);

  // File names in answers open the file, so the names are kept up to date as the work changes them.
  const root = useApp((s) => s.project?.root ?? "");
  const tick = useFiles((s) => s.tick);
  useEffect(() => useProjectFiles.getState().load(root), [root, tick, talk.since === null]);

  // The moment the work ends is marked once, and only when it was seen to go on.
  const busy = talk.since !== null;
  const [justDone, setJustDone] = useState(false);
  const wasBusy = useRef(busy);
  useEffect(() => {
    const ended = wasBusy.current && !busy;
    wasBusy.current = busy;
    // New work that starts at once takes the mark away, so the next end can be marked again.
    setJustDone(ended);
    if (!ended) return;
    const timer = setTimeout(() => setJustDone(false), 1500);
    return () => clearTimeout(timer);
  }, [busy]);

  const question = talk.asks[0];
  const session = talk.state?.id ?? chat.session;
  const cut = useApp((s) => s.cutOff.some((c) => c.session === session)) && talk.status === "ready" && talk.since === null;
  return (
    <main className={`chat ambient${wide ? " wide" : ""}${talk.since !== null ? " working" : ""}${justDone ? " just-done" : ""}`} aria-label="Chat">
      {talk.status === "failed" ? <Failed chat={chat} /> : chat.early ? <div className="talk"><div><Said text={chat.early} /><div className="turn"><div className="fold working"><span className="spinner" aria-hidden /><span>Starting</span></div></div></div></div> : !talk.turns.length ? <Fresh chat={chat} /> : (
        <div ref={scroll} className="talk" onWheel={look} onPointerUp={look} onKeyUp={look} onScroll={(e) => {
          // Reaching the end follows again. Leaving it counts only when the person did it, not when the text grew.
          const box = e.currentTarget;
          if (box.scrollHeight - box.scrollTop - box.clientHeight < 40) toEnd();
        }}>
          <div>{talk.turns.map((turn, i) => {
            const last = i === talk.turns.length - 1;
            return <TurnView key={turn.id} turn={turn} chat={chat} last={last} since={last ? talk.since : null} activity={last ? talk.activity : ""} />;
          })}</div>
        </div>
      )}
      {talk.status !== "failed" && (
        <div className="bottom">
          {away && talk.turns.length > 0 && <button className="button jump" onClick={toEnd}><ArrowDown size={13} />To the end</button>}
          {talk.plan.length > 0 && !question && <Plan steps={talk.plan} />}
          {cut && !question && (
            <div className="card cut-off" role="status">
              <div><div>This work was cut off</div><div className="dim">Keyser stopped in the middle of it, as when the computer is shut down. Everything up to then is kept.</div></div>
              <button className="button main" onClick={() => {
                settleCutOff(session!);
                void send(chat, "Carry on from where you stopped.");
              }}>Carry on</button>
              <button className="button" onClick={() => settleCutOff(session!)}>Leave it</button>
            </div>
          )}
          {question && <AskBox key={question.id} chat={chat} view={question} typedAt={typedAt} waiting={talk.asks.length - 1} />}
          <Composer chat={chat} typedAt={typedAt} />
        </div>
      )}
    </main>
  );
}

function Plan({ steps }: { steps: Talk["plan"] }) {
  const [open, setOpen] = useState(false);
  const done = steps.filter((s) => s.mark === "x").length;
  const now = steps.find((s) => s.mark === "~") ?? steps.find((s) => s.mark === " ");
  return (
    <div className="card plan">
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        <CaretRight size={11} className="caret" /><span>Plan</span>
        <span className="bar" aria-hidden>{steps.map((s, i) => <i key={i} className={s.mark === "x" ? "x" : s.mark === "~" ? "now" : ""} />)}</span>
        <span className="dim">{done} of {steps.length} done</span>{!open && now && <span className="cut next">{now.text}</span>}
      </button>
      {open && <ol>{steps.map((s, i) => <li key={i} className={s.mark === "x" ? "x" : s.mark === "~" ? "now" : ""}>{s.mark === "x" ? <Check size={13} weight="bold" /> : s.mark === "~" ? <CircleHalf size={13} weight="fill" /> : <Circle size={13} />}<span>{s.text}</span></li>)}</ol>}
    </div>
  );
}

/** An empty chat, with the way back to earlier ones. */
function Fresh({ chat }: { chat: Chat }) {
  const { past, order, chats, open, close, loadPast } = useChats();
  const project = useApp((s) => s.project);
  const [all, setAll] = useState(false);
  useEffect(() => void loadPast(), []);
  const here = new Set(order.map((k) => chats[k]!.talk.state?.id ?? chats[k]!.session));
  const earlier = past.filter((p) => !here.has(p.id));
  const empty = useFiles((s) => s.folders[""]?.length === 0);
  if (chat.session && chat.talk.status === "opening") return <div className="fresh"><p>Opening the conversation…</p></div>;
  const ideas = firstTasks(empty);
  return (
    <div className="fresh">
      <div>
        <div className="hello">
          <span className="badge"><Mark size={26} /></span>
          <h1>What are we doing in <em>{project?.name}</em>?</h1>
          <p>Say it in your own words. Keyser reads the project, makes the change, and shows you every step as it goes.</p>
        </div>
        <div className="ideas">
          {ideas.map((idea, i) => { const Icon = IDEA_ICONS[i % IDEA_ICONS.length]!; return (
            <button key={idea.label} className={`idea ${IDEA_KINDS[i % IDEA_KINDS.length]}`} aria-label={idea.label} onClick={() => void send(chat, idea.text)}>
              <i><Icon size={17} /></i><span><b>{idea.label}</b><small>{idea.about}</small></span><ArrowRight size={15} />
            </button>
          ); })}
        </div>
        {earlier.length > 0 && <h2>Earlier chats</h2>}
        {earlier.slice(0, all ? undefined : 4).map((p) => <button key={p.id} className="earlier" onClick={() => {
          // The empty chat has done its job.
          open(p.id, p.title);
          if (!chat.draft) close(chat.key);
        }}><span className="cut">{p.title}</span><span className="dim" style={{ whiteSpace: "nowrap" }}>{when(p.updated)}</span></button>)}
        {!all && earlier.length > 4 && <button className="earlier dim" onClick={() => setAll(true)}>Show all {earlier.length}</button>}
      </div>
    </div>
  );
}

const IDEA_ICONS = [Compass, Flask, Bug];
const IDEA_KINDS = ["k-read", "k-edit", "k-run"];

function Failed({ chat }: { chat: Chat }) {
  const { retry, open, close } = useChats();
  return (
    <div className="fresh">
      <div>
        <h1>{chat.talk.state ? "This chat stopped" : "This chat could not be opened"}</h1>
        <p>{chat.talk.failure}</p>
        <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
          <button className="button main" onClick={retry}>Try again</button>
          <button className="button" onClick={() => useApp.setState({ setup: true })}>Choose a model</button>
          {chat.session && <button className="button" onClick={() => {
            open();
            close(chat.key);
          }}>Start a new chat</button>}
        </div>
      </div>
    </div>
  );
}
