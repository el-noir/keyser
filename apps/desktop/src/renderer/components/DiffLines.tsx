import { useMemo } from "react";
import { useHighlight } from "@/lib/highlight.ts";
import { markChanges, type Marked } from "@/lib/intraline.ts";
import "./DiffLines.css";

export interface CodeRow extends Marked {
  line?: number;
}

/** Lines of code with what was added and removed. Runs that are apart in the file are apart here. */
export function DiffLines({ runs, path }: { runs: CodeRow[][]; path: string }) {
  const marked = useMemo(() => runs.map((run) => markChanges(run.map((r) => ({ ...r, text: r.text.replaceAll("\t", "  ") })))), [runs]);
  const flat = useMemo(() => marked.flat(), [marked]);
  const coloured = useHighlight(useMemo(() => flat.map((r) => r.text).join("\n"), [flat]), path);
  const numbered = flat.some((r) => r.line !== undefined);
  let at = 0;
  return (
    <div className="code-lines">
      <div>
        {marked.map((run, i) => (
          <div key={i}>
            {i > 0 && <div className="gap" />}
            {run.map((row, k) => {
              const html = coloured?.[at++];
              return (
                <div key={k} className={`code-line${row.sign === "+" ? " plus" : row.sign === "-" ? " minus" : ""}`}>
                  {numbered ? <u>{row.line}</u> : <u style={{ width: 14, padding: 0 }} />}
                  <s>{row.sign}</s>
                  <span className="text">
                    {row.mark && <span className="part" style={{ left: `${row.mark[0]}ch`, width: `${row.mark[1] - row.mark[0]}ch` }} />}
                    {html === undefined ? <span>{row.text || " "}</span> : <span dangerouslySetInnerHTML={{ __html: html || " " }} />}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

export const Counts = ({ added, removed }: { added: number; removed: number }) => (
  <span className="mono" style={{ whiteSpace: "nowrap" }}>
    {added > 0 && <span className="added">+{added}</span>}
    {added > 0 && removed > 0 && " "}
    {removed > 0 && <span className="removed">−{removed}</span>}
  </span>
);
