import { useMemo, useState } from "react";
import type { Step } from "@protocol/messages.ts";
import { Counts, DiffLines } from "@/components/DiffLines.tsx";
import { useApp } from "@/state/app.ts";
import { usePanes } from "@/state/panes.ts";
import { rows, type StepRow } from "@/state/transcript.ts";

/** A path as the tree names it, when it is inside the project. */
export function inProject(path: string): string | undefined {
  const root = useApp.getState().project?.root.replaceAll("\\", "/") ?? "";
  const p = path.replaceAll("\\", "/").replace(/^\.\//, "");
  if (p.startsWith(`${root}/`)) return p.slice(root.length + 1);
  return /^(\/|[a-z]:|\.\.(\/|$))/i.test(p) ? undefined : p;
}

export const lines = (step: Step) => ({ added: step.diff?.filter((d) => d.sign === "+").length ?? 0, removed: step.diff?.filter((d) => d.sign === "-").length ?? 0 });

export const Steps = ({ steps }: { steps: Step[] }) => <div className="steps">{useMemo(() => rows(steps), [steps]).map((row) => <Row key={row.steps[0]!.n} row={row} />)}</div>;

function Row({ row: { verb, steps } }: { row: StepRow }) {
  const [open, setOpen] = useState(false);
  const step = steps[0]!;
  const more = steps.length === 1 && Boolean(step.diff?.length || step.output?.trim());
  return (
    <>
      <div className={`step ${step.state}`} title={step.state === "failed" ? "This did not work" : undefined}>
        <button className="verb" disabled={!more} aria-expanded={more ? open : undefined} onClick={() => setOpen(!open)}>{verb}</button>
        <span className="mono" onClick={() => more && setOpen(!open)}>
          {steps.map((s, i) => {
            const path = s.path && inProject(s.path);
            return <span key={s.n}>{i > 0 && ", "}{path ? <span className="path" role="link" onClick={(e) => {
              e.stopPropagation();
              usePanes.getState().openFile(path, Boolean(s.diff));
            }}>{path}</span> : s.what}</span>;
          })}
        </span>
        <Counts {...lines(step)} />
      </div>
      {open && more && <div className="step-more">{step.diff?.length ? <DiffLines runs={[step.diff]} path={step.path ?? ""} /> : <div className="output">{step.output!.trim()}</div>}</div>}
    </>
  );
}
