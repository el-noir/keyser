// What the agent did, one line per step, in the order it happened.
import { BookmarkSimple, Browsers, CaretRight, Code, FilePlus, FileText, GitFork, Globe, Lightning, ListChecks, MagnifyingGlass, PencilSimple, Question, TerminalWindow, Wrench, X, type Icon } from "@phosphor-icons/react";
import { memo, useMemo, useState } from "react";
import type { Step } from "@protocol/messages.ts";
import { Counts, DiffLines } from "@/components/DiffLines.tsx";
import { count, printed } from "@/lib/words.ts";
import { inProject } from "@/state/live.ts";
import { usePanes } from "@/state/panes.ts";
import { kindOf, rows, type StepRow } from "@/state/transcript.ts";
import { CopyButton } from "./CopyButton.tsx";
import "./far.css";

export { inProject } from "@/state/live.ts";

export const lines = (step: Step) => ({ added: step.diff?.filter((d) => d.sign === "+").length ?? 0, removed: step.diff?.filter((d) => d.sign === "-").length ?? 0 });

const ICONS: Record<string, Icon> = {
  read: FileText, write: FilePlus, edit: PencilSimple, search: MagnifyingGlass, bash: TerminalWindow, job: TerminalWindow, web_search: Globe, web_fetch: Globe, browser: Browsers,
  task: GitFork, remember: BookmarkSimple, todo: ListChecks, lsp: Code, skill: Lightning, ask: Question,
};
/** Lines of what a command printed that are shown before the person asks for all of them. */
const OUTPUT = 12;
/** Lines that are kept together, so that the browser can leave out those far from the screen all at once. */
const TOGETHER = 50;

/** `live` while the work is going on. What a step printed is shown when asked for: the live view has it meanwhile. */
export function Steps({ steps, live }: { steps: Step[]; live?: boolean }) {
  const all = useMemo(() => rows(steps), [steps]);
  const some = (from: number) => all.slice(from, from + TOGETHER).map((row) => <Row key={row.steps[0]!.n} row={row} live={live} />);
  return <div className="steps">{Array.from({ length: Math.ceil(all.length / TOGETHER) }, (_, i) => <div key={i} className={(i + 2) * TOGETHER < all.length ? "far" : undefined}>{some(i * TOGETHER)}</div>)}</div>;
}

/** Drawn again only when one of its own steps changed: long work has thousands of these, and something in it changes all the time. */
const Row = memo(function Row({ row: { verb, steps }, live }: { row: StepRow; live?: boolean }) {
  const step = steps[0]!;
  const failed = step.state === "failed";
  const more = steps.length === 1 && Boolean(step.diff?.length || step.output?.trim());
  const [chosen, setOpen] = useState<boolean>();
  const open = more && (chosen ?? false);
  const Mark = failed ? X : ICONS[step.tool] ?? Wrench;
  const command = step.tool === "bash";
  return (
    <div className={`step-item${open ? " open" : ""}`} data-step={step.n}>
      <div className={`step ${step.state} k-${kindOf(step.tool)}${more ? " more" : ""}`} title={failed ? "This did not work" : undefined} onClick={() => more && setOpen(!open)}>
        <span className="mark">{step.state === "running" ? <span className="spinner" role="img" aria-label="Running" /> : <Mark size={13} weight={failed ? "bold" : "regular"} />}</span>
        <button className="verb" disabled={!more} aria-expanded={more ? open : undefined} onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}>{verb}</button>
        <span className={`mono what${command ? " command" : ""}`}>
          {steps.map((s, i) => {
            const path = s.path && inProject(s.path);
            return <span key={s.n}>{i > 0 && <span className="dim">, </span>}{path ? <span className="path" role="link" title={`Open ${path}`} onClick={(e) => {
              e.stopPropagation();
              usePanes.getState().openFile(path, Boolean(s.diff));
            }}>{path}</span> : s.what}</span>;
          })}
        </span>
        <Counts {...lines(step)} />
        {more && <CaretRight size={11} className="caret" />}
      </div>
      {open && <More step={step} />}
    </div>
  );
}, (a, b) => a.live === b.live && a.row.steps.length === b.row.steps.length && a.row.steps.every((s, i) => s === b.row.steps[i]));

function More({ step }: { step: Step }) {
  const [all, setAll] = useState(false);
  if (step.diff?.length) return <div className="step-more"><DiffLines runs={[step.diff]} path={step.path ?? ""} /></div>;
  const said = printed(step.output!).split("\n");
  const shown = all ? said : said.slice(-OUTPUT);
  return (
    <div className="step-more">
      {step.tool === "bash" && <div className="ran mono"><span className="dim">$</span><span className="cut">{step.what}</span><CopyButton text={step.what} what="this command" /></div>}
      {said.length > shown.length && <button className="earlier-lines" onClick={() => setAll(true)}>Show {count(said.length - shown.length, "earlier line")}</button>}
      <div className={`output${step.state === "failed" ? " failed" : ""}`}>{shown.join("\n")}</div>
    </div>
  );
}
