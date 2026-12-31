// What the agent did, one line per step, in the order it happened.
import { BookmarkSimple, Browsers, CaretRight, Code, FilePlus, FileText, GitFork, Globe, Lightning, ListChecks, MagnifyingGlass, PencilSimple, Question, TerminalWindow, Wrench, X, type Icon } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import type { Step } from "@protocol/messages.ts";
import { Counts, DiffLines } from "@/components/DiffLines.tsx";
import { count, printed } from "@/lib/words.ts";
import { useApp } from "@/state/app.ts";
import { usePanes } from "@/state/panes.ts";
import { rows, type StepRow } from "@/state/transcript.ts";
import { CopyButton } from "./CopyButton.tsx";

/** A path as the tree names it, when it is inside the project. */
export function inProject(path: string): string | undefined {
  const root = useApp.getState().project?.root.replaceAll("\\", "/") ?? "";
  const p = path.replaceAll("\\", "/").replace(/^\.\//, "");
  if (p.startsWith(`${root}/`)) return p.slice(root.length + 1);
  return /^(\/|[a-z]:|\.\.(\/|$))/i.test(p) ? undefined : p;
}

export const lines = (step: Step) => ({ added: step.diff?.filter((d) => d.sign === "+").length ?? 0, removed: step.diff?.filter((d) => d.sign === "-").length ?? 0 });

const ICONS: Record<string, Icon> = {
  read: FileText, write: FilePlus, edit: PencilSimple, search: MagnifyingGlass, bash: TerminalWindow, job: TerminalWindow, web_search: Globe, web_fetch: Globe, browser: Browsers,
  task: GitFork, remember: BookmarkSimple, todo: ListChecks, lsp: Code, skill: Lightning, ask: Question,
};
/** Lines of what a command printed that are shown before the person asks for all of them. */
const OUTPUT = 12;

/** `live` while the work is going on: then what went wrong is shown without asking. */
export const Steps = ({ steps, live }: { steps: Step[]; live?: boolean }) => <div className="steps">{useMemo(() => rows(steps), [steps]).map((row) => <Row key={row.steps[0]!.n} row={row} live={live} />)}</div>;

function Row({ row: { verb, steps }, live }: { row: StepRow; live?: boolean }) {
  const step = steps[0]!;
  const failed = step.state === "failed";
  const more = steps.length === 1 && Boolean(step.diff?.length || step.output?.trim());
  const [chosen, setOpen] = useState<boolean>();
  const open = more && (chosen ?? (failed && Boolean(live)));
  const Mark = failed ? X : ICONS[step.tool] ?? Wrench;
  const command = step.tool === "bash";
  return (
    <div className={`step-item${open ? " open" : ""}`}>
      <div className={`step ${step.state}${more ? " more" : ""}`} title={failed ? "This did not work" : undefined} onClick={() => more && setOpen(!open)}>
        <span className="mark">{step.state === "running" ? <span className="spinner" role="img" aria-label="Running" /> : <Mark size={14} />}</span>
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
}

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
