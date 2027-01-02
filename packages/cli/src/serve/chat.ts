// `keyser serve chat`: one conversation, driven by an app instead of a terminal. It uses the same session, the same
// rules for asking and the same undo as the full-screen interface.
import { existsSync } from "node:fs";
import type { AskAnswer, AskView, ChatEvent, ChatMethods, ChatState, Item, ReceiptView, Step } from "@agent-harness/protocol/messages.ts";
import type { ToolCall } from "@agent-harness/core/types.ts";
import { modeChoices, questionFor } from "@agent-harness/tui/session/approvals.ts";
import { explainCall } from "@agent-harness/tui/session/plainwords.ts";
import { diffLines, todoRows } from "@agent-harness/tui/components/toolcard.ts";
import { hostFor } from "../commands/chat.ts";
import { receiptRows, type Receipt } from "../proof/receipt.ts";
import { UsageError } from "../io/usage.ts";
import { titleOf } from "../session/store.ts";
import { compactLine, gateLine, unverifiedLine, withSession, type Session } from "../session/open.ts";
import { plainly } from "./damaged.ts";
import { earlier, keepEarlier, keepWriting, shareEarlier, leftWriting } from "./beside.ts";
import { fewerPictures } from "@agent-harness/protocol/hub.ts";
import { appPage } from "./page.ts";
import { finish, stepFor, transcript } from "./transcript.ts";
import { serve } from "./wire.ts";

const TITLES: Record<AskView["kind"], string> = {
  command: "Run this command?",
  change: "Make this change?",
  note: "Remember this?",
  outside: "Use this outside tool?",
  site: "Open this web page?",
  question: "Keyser has a question",
};

/** How long work that is being stopped may take to wind down when the app closes this conversation. */
const CLOSE_MS = 2500;
/** Saves that take no longer than this are done after every step. Slower ones are put off, so that the work does not wait for them. */
const QUICK_MS = 50;

/** What is on its way while the model is still writing a step that changes something. */
const WRITING: Record<string, string> = { write: "Writing a file", edit: "Writing a change", bash: "Writing a command" };

/** The heart of a receipt. Only what keyser saw for itself, never what the model said. */
export function shortReceipt(r: Receipt): ReceiptView["short"] {
  const named = (command: string) => (command.length > 60 ? "The test" : command.replace(/\s+/g, " "));
  if (r.result === "fail-first") {
    const command = r.proof?.command ?? r.check?.command ?? "The test";
    return [{ label: "Before the change", text: `${named(command)} failed, so the problem was real` }, { label: "After the change", text: `${named(command)} passes` }];
  }
  if (r.result === "proved") return [{ label: "Checked", text: `${named(r.check?.after === "passed" ? r.check.command : (r.ran.findLast((c) => c.passed)?.command ?? "A command"))} passes after the change` }];
  return [{ label: "Not tested", text: r.why ? `${r.why[0]!.toUpperCase()}${r.why.slice(1)}` : "Nothing shows yet that this works" }];
}

function receiptView(session: Session): ReceiptView | undefined {
  const r = session.receipt();
  return r && {
    result: r.result,
    short: shortReceipt(r),
    // The app has an Undo button where the terminal has a command.
    rows: receiptRows(r, session.words === "plain").map(({ label, lines }) => ({ label, lines: lines.map((l) => l.replace(" /undo takes the changes back.", "")) })),
    files: r.files.map((f) => ({ path: f.path, status: f.status, added: f.added ?? 0, removed: f.removed ?? 0 })),
    costUsd: r.costUsd,
    seconds: r.seconds,
  };
}

function start(session: Session, version: string): Promise<number> {
  const host = hostFor(session, version);
  let fresh = !session.resumed;
  let turn: AbortController | undefined;
  let running: Promise<void> | undefined;
  let steps: Step[] = [];
  let count = 0;
  let asks = 0;
  /** The title the conversation will be saved under, shown from its first message on and not only once that is answered. */
  let naming = "";
  /** The message being worked on, when the conversation was last saved during that work, and how long that took. */
  let task = "";
  let saved = 0;
  let took = 0;
  let tookBefore = 0;
  let unsaved = false;
  let due: ReturnType<typeof setTimeout> | undefined;
  const save: (text: string, working?: boolean) => void = host.save;
  /** The answer being written, which is not part of the conversation until it is whole, and when it was last kept. */
  let writing = "";
  let kept = 0;
  /** How long the conversation was when text last arrived, which tells one answer from the next. */
  let textAt = -1;
  const always = new Set<string>();
  const waiting = new Map<number, (answer: AskAnswer | undefined) => void>();
  const spent = new Map<object, number | null>();
  /** Text being streamed goes out in small batches, so a fast model does not flood the app. */
  let pending = "";
  let timer: ReturnType<typeof setTimeout> | undefined;

  const state = (): ChatState => ({
    id: host.id(),
    title: host.title() || naming,
    model: session.model,
    effort: session.effort ?? null,
    efforts: session.efforts.levels,
    mode: session.approvals,
    modes: modeChoices(session.commandsSandboxed),
    safety: session.ownRules ?? session.sandboxNote,
    sandboxed: session.commandsSandboxed,
    spent: [...spent.values()].some((v) => v === null) ? null : [...spent.values()].reduce<number>((n, v) => n + (v ?? 0), 0),
  });
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (pending) wire.emit({ type: "delta", text: pending });
    pending = "";
  };
  const emit = (event: ChatEvent) => {
    flush();
    wire.emit(event);
  };
  const item = (it: Item) => {
    textAt = -1;
    emit({ type: "item", item: it });
  };
  const note = (text: string, tone: "quiet" | "warning" | "error" = "quiet") => item({ kind: "note", text, tone });
  const changed = () => emit({ type: "state", state: state() });
  const idle = (what: string) => {
    if (turn) throw new Error(`Stop the agent first, then ${what}.`);
  };
  /** Work in a folder that was moved or unplugged would quietly make a new one in its place. */
  const folderGone = () => (existsSync(session.cwd) ? "" : `The folder ${session.cwd} is not there any more. Put it back where it was, or open it in its new place.`);
  /** What was said and done so far, with what came before a summary. */
  const everything = (id: string, said: string[] | undefined, title: string): Item[] => fewerPictures([...earlier(session.cwd, id), ...transcript(session.agent.messages, said, title)]);

  /**
   * Saved as the work goes, so a crash or a computer that goes off loses a few seconds and not the whole answer. A long
   * conversation takes longer to save, and is saved less often, so that the work does not wait for the saving.
   */
  const keep = () => {
    clearTimeout(due);
    due = undefined;
    if (!task) return;
    // One slow save is a busy computer, and the first of a program often is. Two in a row are a long conversation.
    const slow = Math.min(took, tookBefore);
    const rest = saved + (slow > QUICK_MS ? slow * 20 : 0) - Date.now();
    // Not left out, only put off: what happens next may be a long time coming, or the end of the program.
    if (rest > 0) return void (due = setTimeout(keep, rest));
    const from = Date.now();
    const id = host.id();
    try {
      save(task, true);
      // It gets a new id when the terminal has gone on with the same conversation in the meantime. Neither saves over the other.
      if (host.id() !== id) changed();
    } catch (e) {
      // Said once, while there is still time to do something about it. The save at the end of the work says it again.
      if (!unsaved) note(`This conversation is not being saved as the work goes. ${plainly(e)}`, "warning");
      unsaved = true;
    }
    saved = Date.now();
    [tookBefore, took] = [took, saved - from];
  };

  /** Puts a question on the screen and waits. Undefined when the work was stopped instead. */
  const put = (view: Omit<AskView, "id">) =>
    new Promise<AskAnswer | undefined>((resolve) => {
      const id = ++asks;
      waiting.set(id, (answer) => {
        waiting.delete(id);
        emit({ type: "asked", id });
        resolve(answer);
      });
      emit({ type: "ask", ask: { id, ...view } });
    });

  // Said once each: a provider may report the same thing with every piece of a long thought.
  let doing = "";
  session.ui.onText = (delta) => {
    doing = "";
    // Two answers with nothing shown between them, as after a note from the person, are two paragraphs and not one.
    const at = session.agent.messages.length;
    if (textAt >= 0 && at !== textAt) pending += "\n\n";
    if (at !== textAt) writing = "";
    textAt = at;
    pending += delta;
    writing += delta;
    if (Date.now() - kept > 2000) {
      kept = Date.now();
      keepWriting(session.cwd, host.id(), at, writing);
    }
    timer ??= setTimeout(flush, 30);
  };
  session.ui.onActivity = (activity) => {
    const text = activity.kind === "waiting" ? "Waiting for the model" : activity.kind === "thinking" ? "Thinking" : (WRITING[activity.name] ?? "Preparing the next step");
    if (text === doing) return;
    doing = text;
    emit({ type: "activity", text });
  };
  session.ui.onRetry = (retry) => {
    // The unfinished answer goes, and the line says why and when the next one is due.
    // What was kept of it for after a crash is out of date with that, so the next piece is kept at once.
    writing = writing.slice(0, Math.max(0, writing.length - retry.takeBack));
    kept = 0;
    const held = Math.min(pending.length, retry.takeBack);
    pending = pending.slice(0, pending.length - held);
    if (retry.takeBack > held) emit({ type: "delta", text: "", back: retry.takeBack - held });
    doing = retry.line;
    emit({ type: "activity", text: retry.line });
  };
  session.ui.onToolCall = (name, input) => {
    doing = "";
    const step = stepFor(++count, name, input);
    steps.push(step);
    item({ kind: "step", step });
    if (name === "todo") emit({ type: "plan", steps: todoRows(input.items) });
  };
  session.ui.onToolResult = (result) => {
    const at = steps.findIndex((s) => s.state === "running" && s.tool === result.name);
    if (at < 0) return;
    steps[at] = finish(steps[at]!, result);
    emit({ type: "step", step: steps[at]! });
    keep();
  };
  session.ui.onGate = (verdict) => {
    if (verdict === "checking") emit({ type: "activity", text: session.check ? `Checking the work: ${session.check}` : "Checking the work" });
    else if (!verdict.pass) note(gateLine(verdict), "warning");
  };
  session.ui.onNotice = (text) => note(text, "warning");
  /** The conversation as it was before it is summarised, which puts the agent's notes in its place. */
  let whole: Item[] = [];
  session.ui.onCompact = (result) => {
    if (result === "working") {
      whole = transcript(session.agent.messages, host.said(), host.title());
      return emit({ type: "activity", text: "Summarising the conversation to make room" });
    }
    if (result.done) keepEarlier(session.cwd, host.id(), [...whole, { kind: "note", text: compactLine(result), tone: "quiet" }]);
    whole = [];
    note(compactLine(result));
  };
  session.ui.ask = async (question, options) => {
    const answer = await put({ kind: "question", title: TITLES.question, body: question, plain: [], why: "", canStopAsking: false, options });
    return answer && "text" in answer ? answer.text : undefined;
  };
  session.ui.approve = async (call: ToolCall) => {
    const gone = folderGone();
    if (gone) {
      if (!turn?.signal.aborted) note(gone, "error");
      turn?.abort(new Error("the folder is gone"));
      return gone;
    }
    const asked = questionFor(call, { mode: session.approvals, sandboxed: session.commandsSandboxed, webSeen: session.webSeen, privateUnheld: session.privateUnheld, allowed: host.allowed(), allowedSites: host.allowedSites(), always });
    if (!asked) return true;
    const diff = diffLines(call.name, call.input);
    const body = asked.kind === "command" ? call.input.command : asked.kind === "site" ? call.input.url : asked.kind === "note" ? call.input.note : asked.kind === "outside" ? `${call.input.name}\n${call.input.args ?? ""}` : call.input.path;
    const answer = await put({
      kind: asked.kind,
      title: TITLES[asked.kind],
      body: String(body ?? "").trim(),
      plain: asked.kind === "command" || asked.kind === "change" ? explainCall(call.name, call.input, diff) : [],
      why: asked.why,
      ...(diff.length ? { diff: diff.slice(0, 200) } : {}),
      ...(asked.remember ? { remember: asked.remember } : {}),
      canStopAsking: asked.canStopAsking,
      options: [],
    });
    if (!answer) return "";
    // Only what was offered counts. An answer the question did not allow is a no.
    if (answer.choice === "yes") return true;
    if (answer.choice === "remember" && asked.remember) {
      if (asked.kind === "site") host.setAllowedSites([...new Set([...host.allowedSites(), asked.remember])]);
      else host.setAllowed([...new Set([...host.allowed(), ...(asked.rememberAll ?? [asked.remember])])]);
      return true;
    }
    if (answer.choice === "session" && asked.canStopAsking) {
      always.add(asked.key);
      return true;
    }
    if (answer.choice === "instead" && answer.text.trim()) {
      host.heard(answer.text);
      item({ kind: "user", text: answer.text });
      return `The user said: ${answer.text}`;
    }
    return "";
  };

  // The agent's browser works in the app's Browser panel when the app has said it has one.
  const page = appPage((event) => emit(event));
  if (session.browser && session.browserPanel) {
    session.browser.host = page;
    session.browser.onWaiting = (on) => emit({ type: "activity", text: on ? "Waiting for you to hand the browser back" : "Using the browser" });
  }

  const run = async (text: string) => {
    turn = new AbortController();
    steps = [];
    task = text;
    saved = 0;
    item({ kind: "user", text });
    if (!host.title()) {
      naming = titleOf(text);
      changed();
    }
    emit({ type: "working", since: Date.now() });
    const agent = session.agent;
    let status = "error";
    try {
      const work = agent.run(text, turn.signal, fresh ? session.front() : undefined);
      // From its first moment: what was asked is not lost with the answer to it.
      keep();
      const result = await work;
      fresh = false;
      status = result.status;
      spent.set(agent, result.summary.cost_usd);
      if (status === "aborted") note("Stopped. The conversation is kept, so you can carry on.");
      else if (result.error) note(plainly(result.error), "error");
      else if (status === "max_turns") note(`Stopped after ${result.summary.turns} model calls, the limit in your settings. Send "continue" to carry on.`, "warning");
      if (result.unverified) note(unverifiedLine(result.unverified), "warning");
    } catch (e) {
      note(plainly(e), "error");
    }
    for (const step of steps) if (step.state === "running") emit({ type: "step", step: { ...step, state: "failed" } });
    // The receipt looks through the whole folder, which can take a while. The conversation is safe before that.
    saved = 0;
    keep();
    keepWriting(session.cwd, host.id(), 0, "");
    try {
      const receipt = receiptView(session);
      if (receipt) item({ kind: "receipt", receipt });
    } catch {
      // A receipt that cannot be built takes nothing away from the work.
    }
    for (const close of [...waiting.values()]) close(undefined);
    turn = undefined;
    task = "";
    unsaved = false;
    try {
      save(text);
    } catch (e) {
      note(`This conversation could not be saved. ${plainly(e)}`, "error");
    }
    changed();
    emit({ type: "idle", status });
  };

  const wire = serve<ChatMethods>({
    send: ({ text }) => {
      if (!text.trim()) return null;
      const gone = folderGone();
      if (gone) throw new Error(gone);
      if (turn) {
        session.agent.steer(text);
        host.heard(text);
        // What a person types is never put off, and with it goes what they saw when they typed it.
        saved = 0;
        keep();
        if (writing && textAt === session.agent.messages.length) keepWriting(session.cwd, host.id(), textAt, writing);
        item({ kind: "user", text, waiting: true });
      } else running = run(text);
      return null;
    },
    stop: () => {
      turn?.abort(new Error("interrupted"));
      for (const close of [...waiting.values()]) close(undefined);
      return null;
    },
    answer: ({ id, answer }) => {
      const resolve = waiting.get(id);
      if (!resolve) throw new Error("That question is no longer open.");
      resolve(answer);
      return null;
    },
    setMode: ({ mode }) => {
      if (!modeChoices(true).some((m) => m.value === mode)) throw new Error(`There is no mode "${mode}".`);
      session.approvals = mode;
      // Kept for the chats opened after this one. A choice that has to be made again in every chat is not a choice.
      try {
        host.saveMode(mode);
      } catch {
        // A settings file that cannot be written leaves the choice in force for this chat.
      }
      changed();
      return null;
    },
    setModel: async ({ model }) => {
      idle("change the model");
      await host.setModel(model);
      changed();
      if (session.effortNote) note(session.effortNote);
      return null;
    },
    setEffort: async ({ level }) => {
      idle("change the effort");
      await host.setEffort(level);
      changed();
      return null;
    },
    models: async () => (await host.models()).map((m) => m.id),
    history: () => {
      const why = host.historyNote?.();
      return { points: host.rewindPoints?.() ?? [], ...(why ? { note: why } : {}) };
    },
    goBack: async ({ point }) => {
      idle("go back");
      const before = host.id();
      const back = await host.rewind!(point);
      if (back.conversation) shareEarlier(session.cwd, before, host.id());
      if (back.empty) fresh = true;
      naming = "";
      emit({ type: "ready", state: state(), items: everything(host.id(), host.said(), host.title()) });
      return { text: back.text, lines: back.lines, conversation: back.conversation };
    },
    undo: () => {
      idle("undo");
      return host.undo?.() ?? null;
    },
    redo: () => {
      idle("redo");
      return host.redo?.() ?? null;
    },
    replay: ({ path }) => host.replay!(path),
    pageReply: (answer) => {
      page.reply(answer);
      return null;
    },
    pageEvent: (event) => {
      page.event(event);
      return null;
    },
    pageHold: ({ held }) => {
      session.browser?.hold(Boolean(held));
      return null;
    },
  });
  if (session.resumed) {
    // An answer that was cut off in the middle joins the conversation as one that was stopped does: as far as it came.
    const left = leftWriting(session.cwd, session.resumed.id, session.agent.messages);
    if (left) session.agent.messages.splice(left.at, 0, { role: "assistant", text: left.text, toolCalls: [] });
  }
  wire.emit({ type: "ready", state: state(), items: session.resumed ? everything(session.resumed.id, session.resumed.said, session.resumed.title) : [] });
  return wire.closed.then(async () => {
    // Closing stops the work. What was said and done so far is saved, so the conversation can be opened again.
    page.end();
    turn?.abort(new Error("the app closed"));
    for (const close of [...waiting.values()]) close(undefined);
    // Something that will not be stopped cannot hold up the end. What it came to is saved as far as it is known.
    await Promise.race([running, new Promise((resolve) => setTimeout(resolve, CLOSE_MS))]);
    saved = 0;
    keep();
    return 0;
  });
}

export async function serveChat(args: string[], version: string): Promise<number> {
  try {
    return await withSession(args, (session) => start(session, version), undefined, { checkpoints: true, interactive: true, memory: true, served: true });
  } catch (e) {
    // The app is listening for lines, so the reason goes to it and not only to the log.
    // The terminal names the id that was typed. In an app nobody typed one.
    const message = e instanceof UsageError && args.includes("--session") && /^No saved session/.test(e.message) ? "This conversation is no longer saved on this computer." : plainly(e);
    process.stdout.write(JSON.stringify({ event: { type: "failed", message } satisfies ChatEvent }) + "\n");
    return 1;
  }
}
