// One message from the person and what came of it: the work, the answer, the changes, and what proves them.
import { ArrowBendUpLeft, ArrowBendUpRight, CaretDown, CaretRight, Copy, Receipt } from "@phosphor-icons/react";
import { memo, useEffect, useState } from "react";
import type { Step } from "@protocol/messages.ts";
import { Counts, DiffLines } from "@/components/DiffLines.tsx";
import { FileIcon } from "@/components/FileIcon.tsx";
import { count, duration, folderOf, money, nameOf } from "@/lib/words.ts";
import { attempt } from "@/state/app.ts";
import { ask, type Chat } from "@/state/chats.ts";
import { useFiles } from "@/state/files.ts";
import { usePanes } from "@/state/panes.ts";
import { split, type Block, type Turn } from "@/state/transcript.ts";
import { Markdown } from "./Markdown.tsx";
import { Steps, inProject, lines } from "./Steps.tsx";

/** Most changed files, and lines of each, shown under an answer. The Changes pane has the rest. */
const FILES = 3;
const LINES = 14;

export const TurnView = memo(({ turn, chat, last, since, activity }: { turn: Turn; chat: Chat; last: boolean; since: number | null; activity: string }) => {
  const working = since !== null;
  const { work, answer } = working ? { work: turn.blocks, answer: [] } : split(turn.blocks);
  const steps = work.flatMap((b) => (b.kind === "steps" ? b.steps : []));
  const [open, setOpen] = useState<boolean>();
  const shown = open ?? (working || (last && steps.length <= 8));
  return (
    <>
      {turn.asked && <div className="said">{turn.asked}</div>}
      <div className="turn">
        {(work.length > 0 || working) && <button className="fold" aria-expanded={shown} onClick={() => setOpen(!shown)}>{shown ? <CaretDown size={12} /> : <CaretRight size={12} />}{working ? <Clock since={since} /> : turn.seconds !== undefined ? `Worked for ${duration(turn.seconds)}` : count(steps.length, "step")}</button>}
        {shown && work.length > 0 && <div className="work-list">{work.map((b, i) => <BlockView key={i} block={b} />)}</div>}
        {working && activity && <div className="now-doing"><span className="dot working" />{activity}</div>}
        {answer.map((b, i) => <BlockView key={i} block={b} />)}
        {!working && <Result turn={turn} steps={steps} chat={chat} last={last} />}
      </div>
    </>
  );
});

function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return `Working, ${duration((now - since) / 1000)}`;
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case "text": return <Markdown text={block.text} />;
    case "steps": return <Steps steps={block.steps} />;
    case "said": return <div className="said">{block.text}</div>;
    case "note": return <div className={`note ${block.tone}`}>{block.text}</div>;
  }
}

function Result({ turn, steps, chat, last }: { turn: Turn; steps: Step[]; chat: Chat; last: boolean }) {
  const [undone, setUndone] = useState<{ title: string; lines: string[] } | null>(null);
  const edits = steps.filter((s) => s.diff?.length && s.path && s.state === "ok" && inProject(s.path));
  const paths = [...new Set(edits.map((s) => inProject(s.path!)!))];
  const [whole, setWhole] = useState(false);
  const { receipt } = turn;
  const text = turn.blocks.flatMap((b) => (b.kind === "text" ? [b.text] : [])).at(-1) ?? "";
  const proof = receipt?.files.length ? (whole ? receipt.rows : receipt.short.map(({ label, text }) => ({ label, lines: [text] }))) : [];
  const change = async (method: "undo" | "redo") => {
    const back = await attempt(ask(chat, method));
    if (back === undefined) return;
    setUndone(method === "undo" ? (back ?? { title: "", lines: ["There is nothing to undo."] }) : null);
    useFiles.getState().refresh();
  };
  if (!receipt && !text && !paths.length) return null;
  return (
    <>
      {last && paths.slice(0, FILES).map((path) => {
        const own = edits.filter((s) => inProject(s.path!) === path);
        const all = own.flatMap((s) => s.diff!);
        const sum = own.map(lines).reduce((a, b) => ({ added: a.added + b.added, removed: a.removed + b.removed }));
        return (
          <div key={path} className="snippet">
            <button className="head" title={`Open ${path}`} onClick={() => usePanes.getState().openFile(path, true)}><FileIcon name={nameOf(path)} /><b>{nameOf(path)}</b><span className="dim cut">{folderOf(path)}</span><span className="space" /><Counts {...sum} /></button>
            <DiffLines runs={[all.slice(0, LINES)]} path={path} />
            {all.length > LINES && <div className="more">{count(all.length - LINES, "more line")}</div>}
          </div>
        );
      })}
      {last && paths.length > FILES && <button className="fold" onClick={() => usePanes.getState().openChanges()}>{count(paths.length - FILES, "more changed file")}</button>}
      {proof.length > 0 && <dl className="proof">{proof.flatMap((r) => [<dt key={`${r.label}t`}>{r.label}</dt>, <dd key={r.label}>{r.lines.map((l, i) => <div key={i}>{l}</div>)}</dd>])}</dl>}
      {undone && <div className="note">{[undone.title && `Undone: ${undone.title}`, ...undone.lines].filter(Boolean).join("\n")}</div>}
      <div className="foot-row">
        {last && receipt && receipt.files.length > 0 && (undone?.title ? <button onClick={() => void change("redo")}><ArrowBendUpRight size={14} />Bring it back</button> : <button onClick={() => void change("undo")}><ArrowBendUpLeft size={14} />Undo</button>)}
        {text && <button onClick={() => void navigator.clipboard.writeText(text)}><Copy size={14} />Copy</button>}
        {proof.length > 0 && <button aria-expanded={whole} onClick={() => setWhole(!whole)}><Receipt size={14} />{whole ? "Short receipt" : "Full receipt"}</button>}
        <span className="space" />
        {receipt?.costUsd != null && <span>{money(receipt.costUsd)}</span>}
      </div>
    </>
  );
}
