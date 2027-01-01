// Everything the phone shows: getting connected, the list of conversations, and one conversation with its questions.
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { LiveChat } from "@agent-harness/protocol/hub.ts";
import type { AskView, DiffLine, ReceiptView, Step } from "@agent-harness/protocol/messages.ts";
import { Back, Bookmark, Check, Chevron, Computer, Cross, Folder, Globe, Mark, Pencil, Proof, Question, Send, Spinner, Stop, Terminal, Warning } from "./icons.tsx";
import { answer, back, forget, look, open, send, stop, watch, type Phone, type Talk } from "./phone.ts";
import { ending, lasted, projectName, turns, type Block } from "./talk.ts";
import { Words } from "./words.tsx";

function usePhone(): Phone {
  const [, again] = useState(0);
  const drawn = look();
  // Listening starts a moment after the first drawing. A computer that answers within that moment
  // must not be missed, or the page would sit on "Connecting" with the connection made.
  useLayoutEffect(() => {
    const stop = watch(() => again((n) => n + 1));
    if (look() !== drawn) again((n) => n + 1);
    return stop;
  }, []);
  return drawn;
}

/** Counts along once a second while something is timed. */
function useNow(on: boolean): number {
  const [now, set] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return on ? Math.max(now, Date.now()) : now;
}

export function App() {
  const phone = usePhone();
  if (phone.stage === "scan") return <Scan />;
  if (phone.stage === "connecting") return <Alone><Spinner size={22} /><h1>Connecting to {phone.computer || "your computer"}</h1></Alone>;
  if (phone.stage === "asking") return <Asking number={phone.number} />;
  if (phone.stage === "refused") return <Refused why={phone.why} />;
  const chat = phone.chats.find((c) => c.chat === phone.at);
  return (
    <>
      {phone.stage === "lost" && <div class="lost" role="status"><Spinner size={14} /><span>Looking for {phone.computer || "your computer"}. Is this phone on the same Wi-Fi?</span></div>}
      {chat ? <Conversation key={chat.chat} chat={chat} talk={phone.talks[chat.chat]} phone={phone} /> : <Home phone={phone} />}
    </>
  );
}

const Alone = ({ children }: { children: ComponentChildren }) => <main class="alone">{children}</main>;

function Scan() {
  return (
    <Alone>
      <Mark size={44} />
      <h1>Use Keyser from this phone</h1>
      <p>See what the agent is doing on your computer and answer its questions from here.</p>
      <ol class="how">
        <li><i>1</i><span>Open Keyser on your computer.</span></li>
        <li><i>2</i><span>Choose <b>Use from phone</b>.</span></li>
        <li><i>3</i><span>Point this phone's camera at the code it shows.</span></li>
      </ol>
    </Alone>
  );
}

function Asking({ number }: { number: string }) {
  return (
    <Alone>
      <Computer size={30} />
      <h1>Say yes on your computer</h1>
      <p>Keyser on your computer is showing a number. If it is this one, choose <b>Allow</b> there.</p>
      <div class="number" aria-label={`The number is ${number.split("").join(" ")}`}>{number.split("").map((d) => <span>{d}</span>)}</div>
      <p class="dim">Nothing is shown here until you do.</p>
    </Alone>
  );
}

function Refused({ why }: { why: Phone["why"] }) {
  const [title, text] =
    why === "code" ? ["This code no longer works", "A code works once and for five minutes. Show a new one on your computer and scan it."]
    : why === "removed" ? ["This phone was removed", "Someone removed this phone in Keyser on your computer. To use it again, show a new code there and scan it."]
    : why === "refused" ? ["Your computer said no", "To try again, show a new code in Keyser on your computer and scan it."]
    : why === "off" ? ["Phones are turned off", "Use from phone was turned off in Keyser on your computer. Turn it on there, then open this page again."]
    : why === "old" ? ["This page is out of date", "Keyser on your computer was updated. Close this page and open it again."]
    : ["Your computer is busy", "Too many phones are trying to connect at once. Try again in a moment."];
  return (
    <Alone>
      <Warning size={30} />
      <h1>{title}</h1>
      <p>{text}</p>
      {(why === "off" || why === "old" || why === "busy") && <button class="button main" onClick={() => location.reload()}>Try again</button>}
    </Alone>
  );
}

// ---- The list ----

function Home({ phone }: { phone: Phone }) {
  const now = useNow(phone.chats.some((c) => c.since !== null)) + phone.ahead;
  const needs = phone.chats.filter((c) => c.ask);
  const working = phone.chats.filter((c) => !c.ask && c.since !== null);
  const quiet = phone.chats.filter((c) => !c.ask && c.since === null);
  const [menu, setMenu] = useState(false);
  return (
    <main class="home">
      <header class="top">
        <Mark size={26} />
        <div class="grow">
          <b>Keyser</b>
          <span class="dim cut"><i class={`dot ${phone.stage === "ready" ? "on" : ""}`} />{phone.computer}</span>
        </div>
        <button class="plain" aria-expanded={menu} onClick={() => setMenu(!menu)}>This phone</button>
      </header>
      {menu && (
        <section class="card menu">
          <p>This phone holds a key that lets it reach Keyser on <b>{phone.computer}</b>. You can also remove it there, under Use from phone.</p>
          <button class="button" onClick={forget}>Disconnect this phone</button>
        </section>
      )}
      {phone.chats.length === 0 && (
        <div class="empty">
          <Computer size={28} />
          <b>No chat is open on your computer</b>
          <span>Open a chat in Keyser there and it shows up here.</span>
        </div>
      )}
      <Group title="Needs you" chats={needs} now={now} />
      <Group title="Working" chats={working} now={now} />
      <Group title={needs.length + working.length ? "Quiet" : "Chats"} chats={quiet} now={now} />
    </main>
  );
}

function Group({ title, chats, now }: { title: string; chats: LiveChat[]; now: number }) {
  if (!chats.length) return null;
  return (
    <section class="group">
      <h2>{title}<span>{chats.length}</span></h2>
      {chats.map((c) => (
        <button key={c.chat} class={`row ${c.ask ? "needs" : c.since !== null ? "working" : ""}`} onClick={() => void open(c.chat)}>
          <div class="grow">
            <b class="cut">{c.title || "New chat"}</b>
            <span class="where cut"><Folder size={13} />{projectName(c.folder)}</span>
            {c.ask ? <span class="state needs"><i class="dot" />{c.ask.title}</span>
              : c.since !== null ? <span class="state working"><Spinner size={12} />Working for {lasted(now - c.since)}</span>
              : <span class="state">{ending(c.ended)}</span>}
            {c.ask && c.ask.body && <code class="cut">{c.ask.body}</code>}
          </div>
          <Chevron size={16} />
        </button>
      ))}
    </section>
  );
}

// ---- One conversation ----

function Conversation({ chat, talk, phone }: { chat: LiveChat; talk: Talk | undefined; phone: Phone }) {
  const mirror = talk?.mirror;
  const online = phone.stage === "ready";
  const working = (mirror?.since ?? chat.since) !== null;
  const now = useNow(working) + phone.ahead;
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  });
  const ask = mirror?.asks[0];
  const all = mirror ? turns(mirror.items) : [];
  return (
    <main class="talk">
      <header class="top">
        <button class="plain icon-only" aria-label="Back to all chats" onClick={back}><Back /></button>
        <div class="grow">
          <b class="cut">{mirror?.state?.title || chat.title || "New chat"}</b>
          <span class="dim cut"><Folder size={13} />{projectName(chat.folder)}{mirror?.state?.model ? ` · ${mirror.state.model.split("/").pop()}` : ""}</span>
        </div>
      </header>
      <div class="scroll" ref={scroller} onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      }}>
        {!mirror?.state && !mirror?.failed && <div class="empty"><Spinner size={20} /></div>}
        {mirror?.failed && <div class="note error">{mirror.failed}</div>}
        {mirror?.state && all.length === 0 && <div class="empty"><b>Nothing has been said yet</b><span>Write below to give Keyser something to do in {projectName(chat.folder)}.</span></div>}
        {all.map((turn, i) => (
          <article key={i}>
            {turn.asked && <div class="asked">{turn.asked}</div>}
            {turn.blocks.map((block, j) => <BlockView key={j} block={block} live={working && i === all.length - 1} />)}
            {turn.receipt && <Receipt receipt={turn.receipt} />}
          </article>
        ))}
        {working && mirror && mirror.plan.length > 0 && <Plan steps={mirror.plan} />}
      </div>
      <footer class="dock">
        {working && !ask && (
          <div class="busy">
            <Spinner size={14} />
            <span class="grow cut">{talk?.activity || "Working"}</span>
            <span class="dim">{lasted(now - (mirror?.since ?? chat.since ?? now))}</span>
            <button class="button small" disabled={!online} onClick={() => void stop(chat.chat).catch(() => {})}><Stop size={14} />Stop</button>
          </div>
        )}
        {ask && <Ask chat={chat.chat} view={ask} more={mirror!.asks.length - 1} online={online} />}
        <Composer chat={chat.chat} online={online && Boolean(mirror?.state)} placeholder={ask ? (ask.kind === "question" ? "Or answer in your own words" : "Or tell Keyser what to do instead") : working ? "Add something while Keyser works" : "Message Keyser"} ask={ask} />
      </footer>
    </main>
  );
}

function BlockView({ block, live }: { block: Block; live: boolean }) {
  if (block.kind === "text") return <Words text={block.text} />;
  if (block.kind === "said") return <div class="asked said">{block.text}</div>;
  if (block.kind === "note") return <div class={`note ${block.tone}`}>{block.text}</div>;
  return <Steps steps={block.steps} live={live} />;
}

/** Past this many, finished steps fold into one line so that the answer is not pushed off the screen. */
const FEW = 4;

function Steps({ steps, live }: { steps: Step[]; live: boolean }) {
  const [all, setAll] = useState(false);
  const failed = steps.filter((s) => s.state === "failed").length;
  const shown = all || live || steps.length <= FEW ? steps : [];
  return (
    <div class="steps">
      {!live && steps.length > FEW && (
        <button class="fold" aria-expanded={all} onClick={() => setAll(!all)}>
          <Chevron size={14} /><span>{steps.length} steps</span>{failed > 0 && <span class="bad">{failed} did not work</span>}
        </button>
      )}
      {(live && steps.length > FEW && !all ? steps.slice(-FEW) : shown).map((s) => <StepRow key={s.n} step={s} />)}
      {live && steps.length > FEW && !all && <button class="fold quiet" onClick={() => setAll(true)}><span>and {steps.length - FEW} earlier</span></button>}
    </div>
  );
}

function StepRow({ step }: { step: Step }) {
  const [open, setOpen] = useState(false);
  const more = Boolean(step.diff?.length || step.output?.trim());
  const added = step.diff?.filter((d) => d.sign === "+").length ?? 0;
  const removed = step.diff?.filter((d) => d.sign === "-").length ?? 0;
  return (
    <div class={`step ${step.state}`}>
      <button disabled={!more} aria-expanded={more ? open : undefined} onClick={() => setOpen(!open)}>
        <span class="mark">{step.state === "running" ? <Spinner size={13} /> : step.state === "failed" ? <Cross size={14} /> : <Check size={14} />}</span>
        <span class="verb">{step.verb}</span>
        <span class="what cut">{step.path ?? step.what}</span>
        {added > 0 && <span class="added">+{added}</span>}
        {removed > 0 && <span class="removed">−{removed}</span>}
      </button>
      {step.pictures?.filter((p) => /^image\/(png|jpeg|webp)$/.test(p.mime)).map((p) => <img class="picture" alt={`What ${step.what} looked like`} src={`data:${p.mime};base64,${p.data}`} />)}
      {open && step.diff && step.diff.length > 0 && <Diff lines={step.diff} />}
      {open && !step.diff?.length && step.output && <pre class="output">{step.output.trim().split("\n").slice(-40).join("\n")}</pre>}
    </div>
  );
}

const Diff = ({ lines }: { lines: DiffLine[] }) => <pre class="diff">{lines.slice(0, 200).map((l) => <span class={l.sign === "+" ? "plus" : "minus"}>{l.sign} {l.text}{"\n"}</span>)}{lines.length > 200 && <span class="dim">and {lines.length - 200} more lines, on your computer</span>}</pre>;

function Plan({ steps }: { steps: { mark: " " | "~" | "x"; text: string }[] }) {
  const done = steps.filter((s) => s.mark === "x").length;
  return (
    <section class="card plan">
      <h3>Plan<span>{done} of {steps.length}</span></h3>
      {steps.map((s) => <div class={s.mark === "x" ? "done" : s.mark === "~" ? "now" : ""}><span class="mark">{s.mark === "x" ? <Check size={13} /> : s.mark === "~" ? <Spinner size={12} /> : <i />}</span><span>{s.text}</span></div>)}
    </section>
  );
}

function Receipt({ receipt }: { receipt: ReceiptView }) {
  const [open, setOpen] = useState(false);
  const title = receipt.result === "proved" ? "Checked and it works" : receipt.result === "fail-first" ? "Failed before, works now" : "Not checked";
  return (
    <section class={`card receipt ${receipt.result}`}>
      <button class="head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Proof size={18} /><b class="grow">{title}</b>
        <span class="dim">{lasted(receipt.seconds * 1000)}{receipt.costUsd !== null ? ` · $${receipt.costUsd.toFixed(2)}` : ""}</span>
      </button>
      {receipt.short.map((r) => <div class="line"><span class="dim">{r.label}</span><span>{r.text}</span></div>)}
      {receipt.files.length > 0 && <div class="line"><span class="dim">Files</span><span>{receipt.files.length === 1 ? receipt.files[0]!.path : `${receipt.files.length} changed`}</span></div>}
      {open && receipt.rows.map((r) => <div class="line tall"><span class="dim">{r.label}</span><span>{r.lines.join("\n")}</span></div>)}
      {open && receipt.files.length > 1 && receipt.files.map((f) => <div class="line file"><span class="cut">{f.path}</span><span>{f.added > 0 && <span class="added">+{f.added}</span>} {f.removed > 0 && <span class="removed">−{f.removed}</span>}</span></div>)}
    </section>
  );
}

// ---- Questions and the message box ----

const YES: Record<AskView["kind"], string> = { command: "Run it", change: "Make the change", note: "Remember it", outside: "Use it", site: "Open it", question: "" };
const SESSION: Partial<Record<AskView["kind"], string>> = { command: "Yes, for all commands in this chat", change: "Yes, for all changes in this chat" };
const ASK_ICON = { command: Terminal, change: Pencil, note: Bookmark, outside: Folder, site: Globe, question: Question };

function Ask({ chat, view, more, online }: { chat: string; view: AskView; more: number; online: boolean }) {
  const [sent, setSent] = useState(false);
  const [wide, setWide] = useState(false);
  // A new question must not inherit a tap that was meant for the one before it.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    setSent(false);
    setArmed(false);
    const timer = setTimeout(() => setArmed(true), 350);
    return () => clearTimeout(timer);
  }, [view.id]);
  const reply = (a: Parameters<typeof answer>[2]) => {
    if (!armed || sent) return;
    setSent(true);
    navigator.vibrate?.(10);
    answer(chat, view.id, a).catch(() => setSent(false));
  };
  const off = !online || sent || !armed;
  const Icon = ASK_ICON[view.kind];
  const question = view.kind === "question";
  const extra = !question && (Boolean(view.remember) || (view.canStopAsking && Boolean(SESSION[view.kind])));
  return (
    <section class={`card ask ${view.kind}`} role="group" aria-label={view.title}>
      <header><span class="mark"><Icon size={16} /></span><b class="grow">{view.title}</b>{more > 0 && <span class="queue">{more} more</span>}</header>
      <div class="about">
        {question || view.kind === "note" ? <div class="body words"><p>{view.body}</p></div>
          : view.kind === "change" ? <div class="body mono cut">{view.body}</div>
          : <pre class="body">{view.kind === "command" && <span class="dim">$ </span>}{view.body}</pre>}
        {view.diff && view.diff.length > 0 && <Diff lines={view.diff} />}
        {(view.plain.length > 0 || view.why) && (
          <ul class="plain">
            {view.plain.map((line) => {
              const careful = /^careful:\s*/i.exec(line);
              return <li class={careful ? "careful" : ""}>{careful ? <><Warning size={15} /><span>{line.slice(careful[0].length)}</span></> : <span>{line}</span>}</li>;
            })}
            {view.why && <li><span>{view.why}</span></li>}
          </ul>
        )}
      </div>
      {question ? <div class="answers tall">{view.options.map((o) => <button class="button" disabled={off} onClick={() => reply({ choice: "option", text: o })}>{o}</button>)}</div> : (
        <>
          <div class="answers">
            <button class="button" disabled={off} onClick={() => reply({ choice: "no" })}>No</button>
            <button class="button main" disabled={off} onClick={() => reply({ choice: "yes" })}>{YES[view.kind]}</button>
          </div>
          {extra && !wide && <button class="plain more" onClick={() => setWide(true)}>More answers</button>}
          {extra && wide && (
            <div class="answers tall">
              {view.remember && <button class="button" disabled={off} onClick={() => reply({ choice: "remember" })}><span class="cut">Always allow {view.remember}</span></button>}
              {view.canStopAsking && SESSION[view.kind] && <button class="button" disabled={off} onClick={() => reply({ choice: "session" })}>{SESSION[view.kind]}</button>}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Composer({ chat, online, placeholder, ask }: { chat: string; online: boolean; placeholder: string; ask: AskView | undefined }) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [text]);
  const go = () => {
    const words = text.trim();
    if (!words || !online) return;
    setText("");
    setProblem("");
    const sent = ask ? answer(chat, ask.id, { choice: ask.kind === "question" ? "option" : "instead", text: words }) : send(chat, words);
    sent.catch((e: Error) => {
      setText(words);
      setProblem(e.message);
    });
  };
  return (
    <>
      {problem && <div class="note error">{problem}</div>}
      <div class="composer">
        <textarea ref={box} rows={1} aria-label="Message" placeholder={online ? placeholder : "Not connected"} disabled={!online} value={text} onInput={(e) => setText(e.currentTarget.value)} />
        <button class="send" aria-label="Send" disabled={!online || !text.trim()} onClick={go}><Send size={18} /></button>
      </div>
    </>
  );
}
