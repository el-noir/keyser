import { ArrowUp, CaretDown, Paperclip, Stop, X } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AskMode } from "@protocol/messages.ts";
import { FileIcon } from "@/components/FileIcon.tsx";
import { MenuButton } from "@/components/Menu.tsx";
import { find } from "@/lib/fuzzy.ts";
import { folderOf, modelName, nameOf } from "@/lib/words.ts";
import { attempt, useApp } from "@/state/app.ts";
import { ask, send, useChats, type Chat } from "@/state/chats.ts";
import { useProjectFiles } from "./projectFiles.ts";

const MODES: Record<AskMode, string> = { ask: "Asks first", "auto-edit": "Edits freely", "full-auto": "Never asks" };

/** The file name being typed after an @, just before the cursor. */
export function mentionAt(text: string, cursor: number): { start: number; query: string } | undefined {
  const found = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, cursor));
  return found ? { start: cursor - found[1]!.length - 1, query: found[1]! } : undefined;
}

/** The project files named with an @ in a message, each once. */
export function mentioned(text: string, files: Set<string>): string[] {
  return [...new Set([...text.matchAll(/(?:^|\s)@(\S+)/g)].map((m) => m[1]!))].filter((path) => files.has(path));
}

export function Composer({ chat, typedAt }: { chat: Chat; typedAt: React.RefObject<number> }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const { draft, talk } = chat;
  const [cursor, setCursor] = useState(0);
  const [files, setFiles] = useState<string[]>();
  const [at, setAt] = useState(0);
  const [closed, setClosed] = useState(false);
  const set = (text: string) => useChats.getState().draft(chat.key, text);

  const mention = closed ? undefined : mentionAt(draft, cursor);
  const found = useMemo(() => (mention && files ? find(files, mention.query, 8) : []), [mention?.query, files]);
  useEffect(() => {
    if (mention) void window.keyser.call("allFiles").then(setFiles, () => setFiles([]));
  }, [mention !== undefined]);
  useEffect(() => setAt(0), [mention?.query]);
  useEffect(() => ref.current?.focus(), [chat.key]);
  useLayoutEffect(() => {
    const box = ref.current!;
    box.style.height = "0";
    box.style.height = `${box.scrollHeight}px`;
  }, [draft]);

  const take = (path: string) => {
    if (!mention) return;
    const text = `${draft.slice(0, mention.start)}@${path} ${draft.slice(cursor)}`;
    const next = mention.start + path.length + 2;
    set(text);
    setCursor(next);
    requestAnimationFrame(() => ref.current?.setSelectionRange(next, next));
  };
  const startMention = () => {
    const text = `${draft}${draft && !/\s$/.test(draft) ? " " : ""}@`;
    set(text);
    setClosed(false);
    setCursor(text.length);
    ref.current?.focus();
  };
  const known = useProjectFiles((s) => s.files);
  const added = useMemo(() => (draft.includes("@") ? mentioned(draft, known) : []), [draft, known]);
  const drop = (path: string) => {
    set(draft.replace(new RegExp(`(^|\\s)@${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)\\s?`), "$1"));
    ref.current?.focus();
  };
  const working = talk.since !== null;
  const go = () => {
    if (!draft.trim()) return;
    typedAt.current = 0;
    void send(chat, draft.trim());
  };
  const placeholder = talk.asks[0] ? (talk.asks[0].kind === "question" ? "Or answer in your own words" : "Or tell Keyser what to do instead") : working ? "Add something while Keyser works" : talk.turns.length ? "Reply, or type @ to add a file" : "What should Keyser do? Type @ to add a file";
  return (
    <div className={`card composer${working ? " busy" : ""}`}>
      {mention && found.length > 0 && (
        <ul className="mentions" role="listbox" aria-label="Files">
          {found.map((path, i) => <li key={path} role="option" aria-selected={i === at} onMouseMove={() => setAt(i)} onMouseDown={(e) => {
            e.preventDefault();
            take(path);
          }}><FileIcon name={nameOf(path)} />{nameOf(path)}<span className="dim cut">{folderOf(path)}</span></li>)}
        </ul>
      )}
      {added.length > 0 && (
        <ul className="chips" aria-label="Files added">
          {added.map((path) => <li key={path} title={path}><FileIcon name={nameOf(path)} /><span className="cut">{nameOf(path)}</span><button aria-label={`Remove ${nameOf(path)}`} onClick={() => drop(path)}><X size={11} /></button></li>)}
        </ul>
      )}
      <textarea ref={ref} data-composer rows={1} aria-label="Message" placeholder={placeholder} value={draft} onChange={(e) => {
        typedAt.current = Date.now();
        setClosed(false);
        setCursor(e.target.selectionStart);
        set(e.target.value);
      }} onSelect={(e) => setCursor(e.currentTarget.selectionStart)} onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (mention && found.length) {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            return setAt((at + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length);
          }
          if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            return take(found[at]!);
          }
          if (e.key === "Escape") return setClosed(true);
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          go();
        } else if (e.key === "Escape" && working) void attempt(ask(chat, "stop"));
      }} />
      <div className="row">
        <button className="icon-button" aria-label="Add a file" title="Add a file" style={{ width: 28, height: 28, marginLeft: -6 }} onClick={startMention}><Paperclip size={16} /></button>
        {talk.state && <Choices chat={chat} />}
        <span className="space" />
        {draft.trim() && <span className="keys"><kbd>Enter</kbd> to send, <kbd>Shift+Enter</kbd> for a new line</span>}
        {working && !draft.trim() ? <button className="send" aria-label="Stop" title="Stop (Esc)" onClick={() => void attempt(ask(chat, "stop"))}><Stop size={13} weight="fill" /></button>
          : <button className="send" aria-label="Send" disabled={!draft.trim()} onClick={go}><ArrowUp size={16} /></button>}
      </div>
    </div>
  );
}

/** How much Keyser may do by itself, and which model answers. */
function Choices({ chat }: { chat: Chat }) {
  const state = chat.talk.state!;
  const [models, setModels] = useState<string[]>();
  const setMode = (mode: AskMode) => {
    const act = () => void attempt(ask(chat, "setMode", { mode }));
    if (mode !== "full-auto" || state.sandboxed) return act();
    useApp.setState({ confirm: { title: "Let Keyser run anything without asking?", detail: "Nothing on this computer holds commands inside the project folder, so a wrong one can change or delete anything you can. That includes a command a web page talks the agent into. File changes in the project can be undone. The rest cannot.", buttons: [{ label: "Never ask", act }, { label: "Keep asking" }] } });
  };
  const caret = <CaretDown size={10} className="dim" />;
  return (
    <>
      <MenuButton up className="pick" label="When to ask" items={state.modes.map((m) => ({ label: m.label, detail: m.description, chosen: m.value === state.mode, act: () => setMode(m.value) }))}>{MODES[state.mode]}{caret}</MenuButton>
      <MenuButton up className="pick" label="Model" {...((models?.length ?? 0) > 8 ? { search: "Find a model" } : {})} onOpen={() => void ask(chat, "models").then(setModels, () => setModels([]))} items={[
        ...(models === undefined ? [{ title: "Looking for models…" }] : (models.length ? models : [state.model]).map((m) => ({ label: modelName(m), chosen: m === state.model, act: () => void attempt(ask(chat, "setModel", { model: m })) }))),
        "line", { label: "Use another provider…", act: () => useApp.setState({ setup: true }) },
      ]}><span className="cut">{modelName(state.model)}</span>{caret}</MenuButton>
      {state.efforts.length > 0 && <MenuButton up className="pick" label="Effort" items={[{ title: "How hard it thinks" }, { label: "The model's own", chosen: state.effort === null, act: () => void attempt(ask(chat, "setEffort", { level: null })) }, ...state.efforts.map((level) => ({ label: level, chosen: level === state.effort, act: () => void attempt(ask(chat, "setEffort", { level })) }))]}>{state.effort ?? "Effort"}{caret}</MenuButton>}
    </>
  );
}
