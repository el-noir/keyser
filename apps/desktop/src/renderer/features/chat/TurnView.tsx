// One message from the person and what came of it: the work, the answer, the changes, and what proves them.
import { ArrowBendUpLeft, ArrowBendUpRight, ArrowSquareOut, CaretRight, Info, Receipt, SealCheck, Warning, WarningCircle } from "@phosphor-icons/react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { ReceiptView, Step } from "@protocol/messages.ts";
import { Counts, DiffLines } from "@/components/DiffLines.tsx";
import { FileIcon } from "@/components/FileIcon.tsx";
import { count, duration, folderOf, money, nameOf } from "@/lib/words.ts";
import { attempt } from "@/state/app.ts";
import { ask, type Chat } from "@/state/chats.ts";
import { useFiles } from "@/state/files.ts";
import { usePanes } from "@/state/panes.ts";
import { split, summary, type Block, type Turn } from "@/state/transcript.ts";
import { CopyButton } from "./CopyButton.tsx";
import { Markdown } from "./Markdown.tsx";
import { Pictures, picturesOf } from "./Pictures.tsx";
import { Stage } from "./Stage.tsx";
import { Steps, inProject, lines } from "./Steps.tsx";
import { Tape } from "./Tape.tsx";

/** Most lines of one changed file shown under an answer. The Changes pane has the rest. */
const LINES = 14;
/** Changed files whose lines are shown without asking, under the newest answer. */
const OPEN = 2;
/** A message longer than this is folded until the person asks for all of it. */
const LONG = 900;

export const TurnView = memo(({ turn, chat, last, since, activity }: { turn: Turn; chat: Chat; last: boolean; since: number | null; activity: string }) => {
  const working = since !== null;
  const { work, answer } = split(turn.blocks);
  const steps = work.flatMap((b) => (b.kind === "steps" ? b.steps : []));
  const [open, setOpen] = useState<boolean>();
  const shown = open ?? (working || (last && steps.length <= 8));
  const sum = summary(steps);
  // Work that is over can be played again: each step in turn is shown as it was, in the live view.
  const [replay, setReplay] = useState<number | null>(null);
  const playing = replay === null || working ? undefined : steps[replay];
  const turnBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!playing) return;
    const row = turnBox.current?.querySelector(`[data-step="${playing.n}"]`);
    row?.classList.add("pointed");
    row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const timer = setTimeout(() => setReplay((at) => (at === null || at + 1 >= steps.length ? null : at + 1)), playing.diff?.length ? 1900 : 1300);
    return () => {
      clearTimeout(timer);
      row?.classList.remove("pointed");
    };
  }, [playing?.n]);
  const pictures = useMemo(() => picturesOf(steps), [turn.blocks]);
  return (
    <>
      {turn.asked && <Said text={turn.asked} />}
      <div className="turn" ref={turnBox}>
        {(work.length > 0 || working) && (
          <button className={`fold${working ? " working" : ""}`} aria-expanded={shown} onClick={() => setOpen(!shown)}>
            <CaretRight size={11} className="caret" />
            {working ? <Clock since={since} /> : <span>{turn.seconds !== undefined ? `Worked for ${duration(turn.seconds)}` : count(steps.length, "step")}</span>}
            {sum && (working || turn.seconds !== undefined) && <span className="sum cut">{sum}</span>}
          </button>
        )}
        <Tape turn={turn} live={working} replaying={playing?.n} onReplay={!working && steps.length > 1 ? () => setReplay(replay === null ? 0 : null) : undefined} />
        {playing && <Stage key="replay" step={playing} activity="" answering={false} replay />}
        {shown && work.length > 0 && <div className="work-list">{work.map((b, i) => <BlockView key={i} block={b} quiet live={working && (b.kind !== "text" || (i === work.length - 1 && !answer.length))} />)}</div>}
        <Pictures pictures={pictures} />
        {answer.map((b, i) => <BlockView key={i} block={b} live={working && i === answer.length - 1} />)}
        {working && !chat.talk.asks.length && <Stage step={answer.length ? undefined : steps.at(-1)} activity={activity} answering={answer.some((b) => b.kind === "text")} />}
        {!working && <Result turn={turn} steps={steps} chat={chat} last={last} />}
      </div>
    </>
  );
  // The chat is a new one with every word that arrives. Only the newest message has a use for that.
}, (a, b) => a.turn === b.turn && a.last === b.last && a.since === b.since && a.activity === b.activity && (a.chat === b.chat || (!b.last && a.chat.engine === b.chat.engine)));

/** What the person wrote. */
export function Said({ text, added }: { text: string; added?: boolean }) {
  const long = text.length > LONG || text.split("\n").length > 14;
  const [all, setAll] = useState(false);
  return (
    <div className={`said-row${added ? " added" : ""}`}>
      <div className="said-line"><CopyButton text={text} what="what you wrote" /><div className={`said${long && !all ? " folded" : ""}`}>{text}</div></div>
      {(added || long) && (
        <div className="said-tools">
          {added && <span>Added while Keyser was working</span>}
          {long && <button onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</button>}
        </div>
      )}
    </div>
  );
}

function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span>{`Working, ${duration((now - since) / 1000)}`}</span>;
}

const TONES = { quiet: Info, warning: Warning, error: WarningCircle };

const BlockView = memo(function BlockView({ block, quiet, live }: { block: Block; quiet?: boolean; live?: boolean }) {
  switch (block.kind) {
    case "text": return <Markdown text={block.text} quiet={quiet} live={live} />;
    case "steps": return <Steps steps={block.steps} live={live} />;
    case "said": return <Said text={block.text} added />;
    case "note": {
      const Mark = TONES[block.tone];
      return <div className={`note ${block.tone}`}><Mark size={14} /><span>{block.text}</span></div>;
    }
  }
});

function Result({ turn, steps, chat, last }: { turn: Turn; steps: Step[]; chat: Chat; last: boolean }) {
  const [undone, setUndone] = useState<{ title: string; lines: string[] } | null>(null);
  const [whole, setWhole] = useState(false);
  const foot = useRef<HTMLDivElement>(null);
  // The longer receipt pushes these buttons down. They stay in view, so the same click can fold it again.
  useEffect(() => {
    if (whole) foot.current?.scrollIntoView({ block: "nearest" });
  }, [whole]);
  const { receipt } = turn;
  const text = turn.blocks.flatMap((b) => (b.kind === "text" ? [b.text] : [])).at(-1) ?? "";
  const edits = steps.filter((s) => s.diff?.length && s.path && s.state === "ok" && inProject(s.path));
  const proof = receipt?.files.length ? (whole ? receipt.rows : receipt.short.map(({ label, text }) => ({ label, lines: [text] }))) : [];
  const change = async (method: "undo" | "redo") => {
    const back = await attempt(ask(chat, method));
    if (back === undefined) return;
    setUndone(method === "undo" ? (back ?? { title: "", lines: ["There is nothing to undo."] }) : null);
    useFiles.getState().refresh();
  };
  if (!receipt && !text && !edits.length) return null;
  return (
    <>
      {edits.length > 0 && <Changed edits={edits} receipt={receipt} last={last} />}
      {receipt && proof.length > 0 && <Proof receipt={receipt} rows={proof} whole={whole} />}
      {undone && <div className="note"><ArrowBendUpLeft size={14} /><span>{[undone.title && `Undone: ${undone.title}`, ...undone.lines].filter(Boolean).join("\n")}</span></div>}
      <div ref={foot} className={`foot-row${last ? "" : " older"}`}>
        {last && receipt && receipt.files.length > 0 && (undone?.title ? <button onClick={() => void change("redo")}><ArrowBendUpRight size={14} />Bring it back</button> : <button onClick={() => void change("undo")}><ArrowBendUpLeft size={14} />Undo</button>)}
        {text && <CopyButton text={text} what="the answer">Copy</CopyButton>}
        {proof.length > 0 && <button aria-expanded={whole} onClick={() => setWhole(!whole)}><Receipt size={14} />{whole ? "Short receipt" : "Full receipt"}</button>}
        <span className="space" />
        {receipt?.costUsd != null && <span className="spent" title="What this answer cost">{money(receipt.costUsd)}</span>}
      </div>
    </>
  );
}

/** The files an answer changed. Each opens beside the chat, and shows its lines here when asked. */
function Changed({ edits, receipt, last }: { edits: Step[]; receipt: ReceiptView | undefined; last: boolean }) {
  const paths = [...new Set(edits.map((s) => inProject(s.path!)!))];
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const files = paths.map((path) => {
    const own = edits.filter((s) => inProject(s.path!) === path);
    return { path, diff: own.flatMap((s) => s.diff!), sum: own.map(lines).reduce((a, b) => ({ added: a.added + b.added, removed: a.removed + b.removed })), status: receipt?.files.find((f) => f.path === path)?.status };
  });
  const total = files.reduce((a, f) => ({ added: a.added + f.sum.added, removed: a.removed + f.sum.removed }), { added: 0, removed: 0 });
  return (
    <section className="changed" aria-label="Changed files">
      <header>
        <span>{count(files.length, "file")} changed</span><Counts {...total} /><span className="space" />
        <button onClick={() => usePanes.getState().openChanges()}><ArrowSquareOut size={13} />Review changes</button>
      </header>
      {files.map(({ path, diff, sum, status }, i) => {
        const shown = open[path] ?? (last && i < OPEN);
        return (
          <div key={path} className={`snippet${shown ? " open" : ""}`}>
            <div className="head">
              <button className="toggle" aria-label={`${shown ? "Hide" : "Show"} the lines of ${path}`} aria-expanded={shown} onClick={() => setOpen({ ...open, [path]: !shown })}><CaretRight size={11} className="caret" /></button>
              <button className="name" title={`Open ${path}`} onClick={() => usePanes.getState().openFile(path, true)}><FileIcon name={nameOf(path)} /><b>{nameOf(path)}</b><span className="dim cut">{folderOf(path)}</span></button>
              {status && status !== "changed" && <span className={`tag ${status}`}>{status}</span>}
              <Counts {...sum} />
            </div>
            {shown && <DiffLines runs={[diff.slice(0, LINES)]} path={path} />}
            {shown && diff.length > LINES && <button className="rest" onClick={() => usePanes.getState().openFile(path, true)}>{count(diff.length - LINES, "more line")}</button>}
          </div>
        );
      })}
    </section>
  );
}

const PROOF: Record<ReceiptView["result"], [title: string, meaning: string]> = {
  "fail-first": ["Proved", "The problem was shown to exist, and then shown to be gone."],
  proved: ["Proved", "A check that could fail was run after the last change, and it passed."],
  unverified: ["Not proved", "Nothing shows that this change works yet."],
};

function Proof({ receipt, rows, whole }: { receipt: ReceiptView; rows: { label: string; lines: string[] }[]; whole: boolean }) {
  const [title, meaning] = PROOF[receipt.result];
  const good = receipt.result !== "unverified";
  return (
    <section className={`proof ${good ? "good" : "open"}`} aria-label="Proof">
      <header>{good ? <SealCheck size={17} weight="fill" /> : <Warning size={17} weight="fill" />}<b>{title}</b><span className="cut">{meaning}</span></header>
      <dl className={whole ? "whole" : ""}>{rows.flatMap((r) => [<dt key={`${r.label}t`}>{r.label}</dt>, <dd key={r.label}>{r.lines.map((l, i) => <div key={i}>{l}</div>)}</dd>])}</dl>
    </section>
  );
}
