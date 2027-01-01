// The live view of the work: what Keyser is doing this moment, shown as it happens. A change is written out line by
// line, a command shows what it printed, a file being read is named. It is there only while the work goes on.
import { Eye, PictureInPicture } from "@phosphor-icons/react";
import type { Step } from "@protocol/messages.ts";
import { Counts, DiffLines } from "@/components/DiffLines.tsx";
import { FileIcon } from "@/components/FileIcon.tsx";
import { Mark } from "@/components/Mark.tsx";
import { Shine } from "@/components/Shine.tsx";
import { folderOf, nameOf, printed } from "@/lib/words.ts";
import { inProject } from "@/state/live.ts";
import { setLook, useLook } from "@/state/look.ts";
import { kindOf } from "@/state/transcript.ts";
import { lines } from "./Steps.tsx";

const DOING: Record<string, string> = {
  read: "Reading", edit: "Editing", write: "Writing", search: "Searching for", bash: "Running", job: "Running", web_search: "Searching the web for", web_fetch: "Reading", browser: "In the browser:",
  task: "Handing to a helper:", todo: "Planning", remember: "Noting", lsp: "Checking", skill: "Using", ask: "Asking",
};
/** Lines of a change, or of what a command printed, that fit in the view. */
const FIT = 7;

/** `step` is the newest step of the work, or nothing once the answer is being written after it. */
export function Stage({ step, activity, answering, replay = false }: { step: Step | undefined; activity: string; answering: boolean; /** Shows a step of work that is over, as it was. */ replay?: boolean }) {
  const follow = useLook((s) => s.follow);
  const pinned = useLook((s) => s.pinned);
  const running = step !== undefined && (replay || step.state === "running");
  const path = step?.path && inProject(step.path);
  // Something said about the moment itself, such as waiting for the person, comes before the name of the step.
  const headline = activity || (running ? DOING[step.tool] ?? step.verb : answering ? "Writing the answer" : "Thinking");
  const subject = running && !activity ? (path ? nameOf(path) : step.what) : "";
  return (
    <section className={`now-stage k-${step ? kindOf(step.tool) : "think"}${running ? " running" : ""}${replay ? " replay" : ""}`} aria-label={replay ? "What Keyser did, played again" : "What Keyser is doing now"}>
      <header>
        <Mark state={running ? "doing" : "thinking"} size={17} />
        <span className="doing"><Shine text={headline} />{subject && <b className={path ? "cut" : "cut mono"}>{subject}</b>}</span>
        <span className="space" />
        {!replay && <>
        <button className="follow pin" aria-pressed={pinned} aria-label="Small window" data-tip={pinned ? "Close the small window" : "Show this in a small window that stays above other apps"} onClick={() => setLook({ pinned: !pinned })}><PictureInPicture size={14} weight={pinned ? "fill" : "regular"} /></button>
        <button className="follow" aria-pressed={follow} data-tip={follow ? "Files Keyser changes open beside the chat. Click to stop that." : "Open the files Keyser changes beside the chat, as it works"} onClick={() => setLook({ follow: !follow })}><Eye size={14} weight={follow ? "fill" : "regular"} />{follow ? "Following" : "Follow"}</button>
        </>}
      </header>
      {step && !answering && <View key={step.n} step={step} path={path || undefined} />}
      <i className="sweep ambient" aria-hidden />
    </section>
  );
}

function View({ step, path }: { step: Step; path: string | undefined }) {
  if (step.diff?.length && path) {
    // The end of a long change is what was written last.
    const shown = step.diff.slice(-FIT);
    return (
      <div className="view writing">
        <div className="file"><FileIcon name={nameOf(path)} /><b>{nameOf(path)}</b><span className="dim cut">{folderOf(path)}</span><span className="space" /><Counts {...lines(step)} /></div>
        <DiffLines runs={[shown]} path={path} />
      </div>
    );
  }
  if (step.tool === "bash" || step.tool === "job") {
    const said = step.state === "running" ? [] : printed(step.output ?? "").split("\n").filter((l) => l.trim()).slice(-FIT);
    return (
      <div className="view command mono">
        <div className="ran"><span className="dim">$</span><span className="cut">{step.what}</span>{step.state === "running" && <i className="cursor ambient" />}</div>
        {said.length > 0 && <div className="said">{said.map((line, i) => <div key={i} style={{ animationDelay: `${i * 45}ms` }}>{line}</div>)}</div>}
      </div>
    );
  }
  if (path) return <div className="view reading"><div className="file"><FileIcon name={nameOf(path)} /><b>{nameOf(path)}</b><span className="dim cut">{folderOf(path)}</span></div></div>;
  return null;
}
