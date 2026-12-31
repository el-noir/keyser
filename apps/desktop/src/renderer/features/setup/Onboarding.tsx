// The first start. One window, three steps: connect a model, open a project, give it something to do. Each step says
// what was chosen once it is done, and any finished step can be gone back to.
import { ArrowCounterClockwise, Check, FolderOpen, ListChecks, PencilSimpleLine, Pulse } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { FileIcon } from "@/components/FileIcon.tsx";
import { Logo } from "@/components/Logo.tsx";
import { arrows } from "@/lib/keys.ts";
import { modelName } from "@/lib/words.ts";
import { finishOnboarding, openFolder, pickFolder, refreshAccount, useApp } from "@/state/app.ts";
import { Connect, type Connected } from "./Connect.tsx";
import { firstTasks, type FirstTask } from "./tasks.ts";
import "./setup.css";

type At = "connect" | "open" | "task";
const STEPS: { at: At; label: string }[] = [{ at: "connect", label: "Connect a model" }, { at: "open", label: "Open a project" }, { at: "task", label: "Give it a first task" }];

export function Onboarding() {
  const { account, project } = useApp();
  const [at, setAt] = useState<At>(() => (!account?.model ? "connect" : !project ? "open" : "task"));
  const [connected, setConnected] = useState<Connected>();
  // The folder picker answers through the shared state, like everywhere else a folder is opened.
  useEffect(() => {
    if (at === "open" && project) setAt("task");
  }, [project?.root]);
  const model = account?.model;
  const said: Record<At, string> = {
    connect: model ? `${modelName(model)}${connected?.seconds != null ? `, answered in ${Math.max(0.1, connected.seconds).toFixed(1)}s` : ""}` : "",
    open: project?.name ?? "",
    task: "",
  };
  const reached = (step: At) => (step === "connect" ? true : step === "open" ? Boolean(model) : Boolean(model && project));
  const now = STEPS.findIndex((s) => s.at === at);
  return (
    <main className="onboarding">
      <nav aria-label="Setup steps">
        <ol>
          {STEPS.map((s, i) => {
            const done = i < now || (s.at !== at && Boolean(said[s.at]));
            return (
              <li key={s.at} className={s.at === at ? "now" : done ? "done" : ""} aria-current={s.at === at ? "step" : undefined}>
                <button disabled={s.at === at || !reached(s.at)} onClick={() => setAt(s.at)}>
                  <span className="mark">{done ? <Check size={12} weight="bold" /> : i + 1}</span>
                  <span><span className="label">{s.label}</span>{said[s.at] && s.at !== at && <span className="dim chose">{said[s.at]}</span>}</span>
                </button>
              </li>
            );
          })}
        </ol>
        <p className="dim">Keys and sign-ins stay on this computer. Keyser in the terminal uses the same ones.</p>
      </nav>
      <div className="stage">
        <div className="step-in" key={at}>
          {at === "connect" && (
            <Connect
              intro={<><Logo size={30} /><h1 className="big">Welcome to Keyser</h1><p>Keyser is the agent. The model that answers comes from an account you already have, so the first step is choosing one.</p></>}
              onDone={(c) => {
                setConnected(c);
                void refreshAccount().then(() => setAt(project ? "task" : "open"));
              }}
            />
          )}
          {at === "open" && <OpenStep />}
          {at === "task" && <TaskStep onBack={() => setAt("open")} />}
        </div>
      </div>
    </main>
  );
}

function OpenStep() {
  const { recent, project } = useApp();
  return (
    <div onKeyDown={arrows}>
      <h1>Open a project</h1>
      <p>Keyser works inside one folder at a time: it reads the files there, changes them and runs commands there. Choose a folder with your code, or an empty one to start something new.</p>
      <button className="button main" autoFocus onClick={pickFolder}><FolderOpen size={15} />Choose a folder</button>
      {recent.length > 0 && (
        <div className="groups">
          <section aria-label="Opened before">
            <h2>Opened before</h2>
            <div className="choices">
              {recent.slice(0, 5).map((r) => <button key={r.root} className="choice" onClick={() => openFolder(r.root)}><FileIcon name={r.name} folder /><span>{r.name}</span><span className="dim hint cut">{r.root}</span>{r.root === project?.root && <Check size={13} className="dim" />}</button>)}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function TaskStep({ onBack }: { onBack: () => void }) {
  const project = useApp((s) => s.project);
  const [tasks, setTasks] = useState<FirstTask[]>();
  useEffect(() => {
    let current = true;
    // A folder with only hidden files, such as a fresh git repository, is as good as empty.
    void window.keyser.call("list", { folder: "" }).then((found) => found.filter((e) => !e.name.startsWith(".")).length === 0, () => false).then((empty) => current && setTasks(firstTasks(empty)));
    return () => void (current = false);
  }, [project?.root]);
  return (
    <div>
      <h1>What should Keyser do first in {project?.name}?</h1>
      <p>Pick one to see it work, or start with your own words.</p>
      <div className="choices tasks" onKeyDown={arrows}>
        {tasks?.map((t, i) => <button key={t.label} className="choice tall" autoFocus={i === 0} onClick={() => finishOnboarding(t.text)}><span><span>{t.label}</span><span className="dim">{t.about}</span></span></button>)}
        {tasks && <button className="choice tall" onClick={() => finishOnboarding()}><span><span>I will type my own</span><span className="dim">Opens the chat and waits for you</span></span></button>}
      </div>
      <ul className="expect">
        <li><Pulse size={15} />You see each step as it happens, and can stop it at any moment.</li>
        <li><ArrowCounterClockwise size={15} />Every message is a point you can go back to, files included.</li>
        <li><ListChecks size={15} />It ends by showing what changed and what shows that it works.</li>
      </ul>
      <div className="foot"><button className="button" onClick={onBack}><PencilSimpleLine size={14} />Choose another folder</button></div>
    </div>
  );
}

/** Nothing works without the engine, so when it cannot be asked, that is the whole screen. */
export function EngineTrouble() {
  const why = useApp((s) => s.accountTrouble);
  const [busy, setBusy] = useState(false);
  return (
    <main className="onboarding plain">
      <div className="stage">
        <div>
          <Logo size={30} />
          <h1 className="big">Keyser could not start</h1>
          <p>The part of Keyser that talks to models did not answer. Nothing of yours was changed.</p>
          <div className="trouble" role="alert">{why}</div>
          <div className="foot"><button className="button main" autoFocus disabled={busy} onClick={() => {
            setBusy(true);
            void refreshAccount().finally(() => setBusy(false));
          }}>{busy && <span className="spinner" />}Try again</button></div>
        </div>
      </div>
    </main>
  );
}
