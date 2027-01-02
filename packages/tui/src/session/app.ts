// The terminal interface: a transcript that fills as the agent works, a composer at the bottom, and a status line.
import { CombinedAutocompleteProvider, Container, Editor, Loader, Markdown, ProcessTerminal, SelectList, Spacer, Text, matchesKey, type Component, type Terminal } from "@earendil-works/pi-tui";
import type { Summary } from "@agent-harness/core/trace.ts";
import type { Message, ToolCall } from "@agent-harness/core/types.ts";
import { nextMode, questionFor, type ApprovalMode, type Question } from "./approvals.ts";
import { Footer, gitBranch, shortPath } from "../components/footer.ts";
import { Panel } from "../components/panel.ts";
import { when } from "../setup/prompt.ts";
import { clean, holdsUnseen, spelled } from "../style/harmless.ts";
import { arrived, caret, comet, fade, motion, setMotion, shimmer, spinner, wantsMotion } from "../style/motion.ts";
import { ProofMeter } from "../components/proofmeter.ts";
import { WELCOME_MS, welcome } from "../components/welcome.ts";
import type { TuiHost } from "./host.ts";
import { explainCall } from "./plainwords.ts";
import { COMMANDS, confirmUnprotected, parseCommand, type CommandContext } from "./slash.ts";
import { TaskPanel, type PanelMode } from "../components/taskpanel.ts";
import { Screen } from "../style/screen.ts";
import { accent, bold, dim, editorTheme, green, markdownTheme, red, selectTheme, yellow, magenta, setEdge, setTheme } from "../style/theme.ts";
import { ToolCard, callParts, diffLines, setDiffStyle, type DiffStyle } from "../components/toolcard.ts";

/** Commands that are safe to run while the agent is in the middle of a turn. */
const ANY_TIME = new Set(["help", "cost", "mode", "permissions", "diff", "quit"]);

/** What is sent when cut-off work is carried on. The desktop app sends the same. */
const CARRY_ON = "Carry on from where you stopped.";
/** A command that ignores being asked to stop is ended after two seconds, so this is enough for any. */
const STOPPING_MS = 3000;

const count = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

/** Tokens and cost of every agent used in this sitting, in words. */
export function usageLine(summaries: Summary[]): string {
  const input = summaries.reduce((n, s) => n + s.input_tokens, 0);
  const output = summaries.reduce((n, s) => n + s.output_tokens, 0);
  const priced = summaries.filter((s) => s.cost_usd !== null);
  const cost = priced.length ? ` · $${priced.reduce((n, s) => n + (s.cost_usd ?? 0), 0).toFixed(4)}` : "";
  return `${count(input)} in · ${count(output)} out${cost}`;
}

/** What the user sent: a coloured bar down its left side sets it apart from the agent's words. */
class UserMessage implements Component {
  private inner: Text;
  private drawn: { width: number; rows: string[] } | undefined;
  constructor(text: string, private note = "") {
    this.inner = new Text(bold(text), 0, 0);
  }
  invalidate(): void {
    this.drawn = undefined;
    this.inner.invalidate();
  }
  render(width: number): string[] {
    if (this.drawn?.width !== width) {
      const rows = this.inner.render(Math.max(10, width - 4)).map((row) => ` ${accent("▌")} ${row}`);
      this.drawn = { width, rows: ["", ...rows, ...(this.note ? [` ${accent("▌")} ${dim(this.note)}`] : []), ""] };
    }
    return this.drawn.rows;
  }
}

/** Runs the interface until the user leaves. Resolves with the process exit code. */
export function runTui(host: TuiHost, terminal: Terminal = new ProcessTerminal()): Promise<number> {
  const { session } = host;
  const tui = new Screen(terminal);
  const editor = new Editor(tui, editorTheme);
  const branch = gitBranch(session.cwd);
  setMotion(wantsMotion(process.env, terminal instanceof ProcessTerminal && Boolean(process.stdout.isTTY), host.animations));
  /** The spinner takes the colour of what is happening: thinking, running something, checking, or waiting for you. */
  let phase: (text: string) => string = accent;
  const loader = new Loader(tui, (text) => phase(text), (text) => text, "", spinner());
  const meter = new ProofMeter();
  let steps = 0;
  /** Applies one look setting now. Unknown values are left alone. */
  const look = (key: string, value: string | undefined): string => {
    if (key === "theme") return setTheme(value);
    if (key === "diff" && (value === "auto" || value === "split" || value === "inline")) setDiffStyle(value as DiffStyle);
    if (key === "panel" && (value === "auto" || value === "on" || value === "off")) panel.mode = value as PanelMode;
    return value ?? "";
  };
  editor.setAutocompleteProvider(new CombinedAutocompleteProvider(COMMANDS.map((c) => ({ name: c.name, description: c.description, ...(c.argumentHint ? { argumentHint: c.argumentHint } : {}) })), session.cwd));

  let mode: ApprovalMode = session.approvals;
  let busy = false;
  let fresh = !host.resumedTitle;
  let turn: AbortController | undefined;
  let block: { view: Markdown; text: string } | undefined;
  /** What stands of the same answer above something that was typed while it was written. */
  let above: NonNullable<typeof block>[] = [];
  /** The line that says an answer was lost and is asked for again. One line, however often that happens. */
  let lost: { view: Text; why: string } | undefined;
  let cards: ToolCard[] = [];
  /** What has been said and done. In a container of its own, so a long one costs nothing while only the lines below it change. */
  const transcript = new Container();
  let tail: Component[] = [];
  let onNote: ((text: string) => void) | undefined;
  let closePicker: (() => void) | undefined;
  let hotkeys: Record<string, string> | undefined;
  let chooseHotkey: ((value: string) => void) | undefined;
  let typeInPicker: ((data: string) => boolean) | undefined;
  let activity = "Thinking";
  let startedAt = 0;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let lastCtrlC = 0;
  const always = new Set<string>();
  const spent = new Map<object, Summary>();
  let finish: (code: number) => void = () => {};
  /** The message being worked on, the work itself, and whether the program is ending under it without the person asking. */
  let task = "";
  let running: Promise<void> | undefined;
  let cutShort = false;
  let unsaved = "";

  const panel = new TaskPanel(meter, () => (spent.size ? usageLine([...spent.values()]) : ""));
  for (const key of ["theme", "diff", "panel"] as const) look(key, host.look?.[key]);
  const status = new Footer(() => ({ model: session.model, effort: session.effort, mode, sandboxed: session.commandsSandboxed, folder: session.cwd, branch, ownRules: session.ownRules, usage: spent.size ? usageLine([...spent.values()]) : "" }));
  tail = [editor, status];
  const setTail = (next: Component[]) => {
    for (const c of tail) tui.removeChild(c);
    tail = next;
    for (const c of tail) tui.addChild(c);
    tui.requestRender();
  };
  const insert = (c: Component) => {
    transcript.addChild(c);
    tui.requestRender();
  };
  /** Closes the text being streamed, taking the caret off its end. */
  const endBlock = () => {
    block?.view.setText(block.text);
    block = undefined;
    above = [];
  };
  const say = (text: string) => {
    endBlock();
    insert(new Text(text, 1, 1));
  };
  const showUser = (text: string, note = "") => {
    endBlock();
    insert(new UserMessage(text, note));
  };
  const refresh = () => tui.requestRender();
  /** Saves the conversation as it stands. The work goes on when that fails, and the person is told once. */
  const keep = (working: boolean) => {
    try {
      host.save(task, working);
      if (unsaved) say(dim("This conversation is being saved again."));
      unsaved = "";
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      if (!unsaved) say(yellow(`This conversation is not being saved: ${why}. The work goes on, and saving is tried again as it does.`));
      unsaved = why;
    }
  };
  /** Keeps the screen redrawing for a short arrival or fade, then stops. Does nothing when motion is off. */
  const animate = (ms: number) => {
    if (!motion()) return;
    const redraw = setInterval(() => tui.requestRender(), 45);
    setTimeout(() => clearInterval(redraw), ms + 60);
  };
  /** The line beside the spinner: what the agent is doing and for how long. */
  const working = (what = activity) => {
    activity = what;
    const elapsed = Math.floor((Date.now() - startedAt) / 1000);
    phase = /^Waiting/.test(what) ? dim : /^Checking/.test(what) ? magenta : /^(Thinking|Writing|Summarising)/.test(what) ? accent : yellow;
    loader.setMessage(`${shimmer(what)}${dim(`  ${steps ? `step ${steps} · ` : ""}${elapsed}s · esc to stop`)}`);
  };
  const compose = () => {
    setTail(busy ? [loader, panel, editor, status] : [editor, status]);
    tui.setFocus(editor);
  };

  const pick = (title: string, items: { value: string; label: string; description?: string }[], above?: Component, keys?: Record<string, string>, filter = false, startAt?: string) =>
    new Promise<string | undefined>((resolve) => {
      let query = "";
      const done = (value: string | undefined) => {
        closePicker = hotkeys = chooseHotkey = typeInPicker = undefined;
        compose();
        resolve(value);
      };
      // A long list narrows as the user types: every word typed must be somewhere in the name or its note.
      const show = () => {
        const words = query.toLowerCase().split(/\s+/).filter(Boolean);
        const shown = words.length ? items.filter((i) => words.every((w) => `${i.label} ${i.description ?? ""}`.toLowerCase().includes(w))) : items;
        const list = new SelectList(shown, Math.min(10, Math.max(1, shown.length)), selectTheme, { minPrimaryColumnWidth: 24, maxPrimaryColumnWidth: 60 });
        // Open on the choice in use, so Enter keeps it and the arrows move from there.
        const at = query ? -1 : shown.findIndex((i) => i.value === startAt);
        if (at > 0) list.setSelectedIndex(at);
        list.onSelect = (item) => done(item.value);
        list.onCancel = () => done(undefined);
        const hint = keys ? `↑↓ and enter, or press ${Object.keys(keys).join(" / ")} · esc cancels` : filter ? `↑↓ to move · type to narrow · enter to choose · esc to cancel${query ? `    ${accent("narrowed to:")} ${query}` : ""}` : "↑↓ to move · enter to choose · esc to cancel";
        setTail([...(above ? [above] : [new Text(bold(title) + (filter ? dim(`  ${shown.length} of ${items.length}`) : ""), 1, 0)]), ...(shown.length ? [list] : [new Text(dim("Nothing matches. Backspace to widen."), 1, 0)]), new Text(dim(hint), 1, 0)]);
        tui.setFocus(shown.length ? list : null);
      };
      closePicker = () => done(undefined);
      hotkeys = keys;
      chooseHotkey = done;
      if (filter) {
        typeInPicker = (data) => {
          if (data === "\x7f" || data === "\b") query = query.slice(0, -1);
          else if (data.length === 1 && data >= " " && data !== "\x7f") query += data;
          else return false;
          show();
          return true;
        };
      }
      show();
    });

  /** Takes something that was shown off the screen again. */
  const remove = (c: Component) => transcript.removeChild(c);
  // What the agent shows and asks goes through these.
  session.ui.onRetry = (retry) => {
    let back = retry.takeBack;
    for (const piece of [...above, ...(block ? [block] : [])].reverse()) {
      if (back <= 0) break;
      const had = piece.text.length;
      piece.text = piece.text.slice(0, Math.max(0, had - back));
      piece.view.setText(piece.text);
      if (!piece.text.trim()) remove(piece.view);
      back -= had;
    }
    if (retry.takeBack) endBlock();
    if (lost) remove(lost.view);
    lost = { view: new Text(dim(`↻ ${retry.line}`), 1, 1), why: retry.why };
    insert(lost.view);
    working("Waiting to try again");
  };
  /** Once it is known what became of a lost answer, its line no longer says what is about to happen. */
  const settled = (how = "") => {
    lost?.view.setText(dim(`↻ ${lost.why}${how}`));
    lost = undefined;
  };
  const carriedOn = () => settled(" Asked again, and carried on.");
  session.ui.onText = (delta) => {
    carriedOn();
    if (!block) {
      block = { view: new Markdown("", 1, 1, markdownTheme), text: "" };
      insert(block.view);
    }
    if (!block.text) working("Writing");
    block.text += clean(delta);
    block.view.setText(block.text + caret());
    tui.requestRender();
  };
  session.ui.onToolCall = (name, input) => {
    carriedOn();
    endBlock();
    const card = new ToolCard(name, input);
    steps++;
    cards.push(card);
    insert(card);
    working(callParts(name, input).join(" ").slice(0, 60));
    if (busy) keep(true);
  };
  session.ui.onToolResult = (result) => {
    const card = cards.find((c) => !c.done && c.name === result.name);
    card?.finish(result);
    meter.saw(result.name, result.isError);
    if (card) panel.saw(card.name, card.input, result.isError);
    working("Thinking");
    tui.requestRender();
    if (busy) keep(true);
  };
  session.ui.onGate = (verdict) => {
    endBlock();
    if (verdict === "checking") return working(session.check ? `Checking the work: ${session.check}` : "Checking the work");
    if (!verdict.pass) say(yellow(`↺ ${host.gateLine(verdict)}`));
    working("Thinking");
  };
  session.ui.onNotice = (text) => {
    block = undefined;
    say(yellow(clean(text)));
  };
  session.ui.onCompact = (result) => {
    endBlock();
    if (result === "working") return working("Summarising the conversation to make room");
    say(dim(`≈ ${host.compactLine?.(result) ?? (result.done ? "Summarised the conversation so far, to make room." : "The conversation could not be summarised.")}`));
    working("Thinking");
  };
  /** What the user typed in place of a yes, handed to the agent. */
  const noteInstead = () => {
    say(dim("Type what the agent should do instead, then press Enter."));
    return new Promise<string>((resolve) => {
      onNote = (text) => {
        onNote = undefined;
        showUser(text);
        host.heard?.(text);
        resolve(`The user said: ${text}`);
      };
    });
  };
  /** Reading a web page sends that site a request, so a site the user has not allowed is asked about once. */
  const approveSite = async (call: ToolCall, asked: Question): Promise<true | string> => {
    const site = asked.remember!;
    const question = new Panel(yellow(bold("Your OK is needed")), yellow, () => [
      call.name === "browser" ? "The agent wants to open this web page in its browser:" : "The agent wants to read this web page:",
      "",
      `  ${bold(spelled(String(call.input.url ?? "").trim()))}`,
      "",
      dim(asked.why),
    ]);
    working("Waiting for your answer");
    const answer = await pick("", [
      { value: "yes", label: "Yes, read it", description: "y" },
      { value: "remember", label: `Yes, and always allow ${site} from now on`, description: "a" },
      { value: "always", label: "Yes, and stop asking about web pages this session", description: "s" },
      { value: "no", label: "No, skip it", description: "n" },
      { value: "note", label: "No, and tell it what to do instead", description: "e" },
    ], question, { y: "yes", a: "remember", s: "always", n: "no", e: "note" });
    working("Thinking");
    cards.find((c) => !c.done && c.name === call.name)?.restart();
    if (answer === "remember") {
      host.setAllowedSites([...new Set([...host.allowedSites(), site])]);
      say(dim(`${site} is always allowed now. /permissions lists the sites you have allowed.`));
    }
    if (answer === "always") always.add("web_fetch");
    if (answer === "yes" || answer === "remember" || answer === "always") return true;
    return answer === "note" ? noteInstead() : "";
  };
  // The agent's own question: its choices, plus room for an answer it did not think of.
  session.ui.ask = async (asked, options) => {
    const question = new Panel(accent(bold("The agent has a question")), accent, () => [clean(asked)]);
    working("Waiting for your answer");
    const answer = await pick("", [...options.map((label, i) => ({ value: `o${i}`, label: clean(label), ...(i === 0 ? { description: "recommended" } : {}) })), { value: "other", label: "Something else", description: "type your own answer" }], question);
    working("Thinking");
    cards.find((c) => !c.done && c.name === "ask")?.restart();
    if (answer === undefined) return undefined;
    if (answer !== "other") {
      const chosen = options[Number(answer.slice(1))]!;
      say(dim(`You chose: ${chosen}`));
      return chosen;
    }
    say(dim("Type your answer, then press Enter."));
    return new Promise<string>((resolve) => {
      onNote = (text) => {
        onNote = undefined;
        showUser(text);
        resolve(text);
      };
    });
  };
  session.ui.approve = async (call: ToolCall) => {
    const asked = questionFor(call, { mode, sandboxed: session.commandsSandboxed, webSeen: Boolean(session.webSeen), privateUnheld: Boolean(session.privateUnheld), allowed: host.allowed(), allowedSites: host.allowedSites(), always });
    if (!asked) return true;
    if (asked.kind === "site") return approveSite(call, asked);
    const [verb, what] = callParts(call.name, call.input);
    const isCommand = asked.kind === "command";
    const note = asked.kind === "note";
    const outside = asked.kind === "outside" ? spelled(String(call.input.name ?? "")) : undefined;
    const sent = spelled(String(call.input.args ?? "{}")).replace(/\s+/g, " ");
    const command = spelled(String(call.input.command ?? "").trim());
    const prefix = asked.rememberAll?.map((p) => `"${p}"`).join(" and ");
    const diff = diffLines(call.name, call.input);
    const why = mode === "ask" && asked.canStopAsking ? `${asked.why} Shift+Tab changes that.` : asked.why;
    // What the eye would miss is said: characters that do not show, and a command that is longer than the window.
    const careful = [
      ...(holdsUnseen(call.input) ? ["Careful: this holds characters that do not show, or that change how the text around them looks. They are written out here, like \\x1b or \\u202e."] : []),
      ...(isCommand && command.split("\n").length > terminal.rows - 16 ? [`Careful: this command has ${command.split("\n").length} lines. Scroll up to read all of it.`] : []),
    ];
    const question = new Panel(yellow(bold("Your OK is needed")), yellow, () => [
      isCommand ? "The agent wants to run this command:" : note ? `The agent wants to remember this ${call.input.about === "user" ? "about you, for every project" : "about this project"}:` : outside !== undefined ? `The agent wants to use the outside tool ${bold(outside)} with:` : `The agent wants to ${verb.toLowerCase()} ${bold(what)}:`,
      "",
      ...(outside !== undefined ? [`  ${sent.slice(0, 400)}${sent.length > 400 ? dim(` … ${sent.length - 400} more characters`) : ""}`] : []),
      ...(note ? [`  ${bold(spelled(String(call.input.note ?? "").trim()))}`, ...(call.input.replaces ? [dim(`  in place of the note that holds "${spelled(String(call.input.replaces))}"`)] : [])] : []),
      ...(isCommand ? [`  ${dim("$")} ${bold(command)}`] : diff.slice(0, 10).map((d) => `  ${(d.sign === "+" ? green : red)(`${d.sign} ${d.text}`)}`)),
      ...(diff.length > 10 ? [dim(`  … ${diff.length - 10} more lines`)] : []),
      "",
      // Looked up from the command itself, never the model's own account of it.
      ...(session.words === "plain" ? [bold("In plain words"), ...explainCall(call.name, call.input, diff).map((line) => (line.startsWith("Careful:") ? yellow(`  ${line}`) : `  ${line}`)), ""] : []),
      ...careful.map((line) => yellow(line)),
      dim(why),
    ]);
    working("Waiting for your answer");
    const answer = await pick("", [
      { value: "yes", label: "Yes, go ahead", description: "y" },
      ...(prefix ? [{ value: "remember", label: `Yes, and always allow ${prefix} from now on`, description: "a" }] : []),
      ...(!asked.canStopAsking ? [] : [{ value: "always", label: `Yes, and stop asking about ${isCommand ? "commands" : outside !== undefined ? "this tool" : `${call.name}s`} this session`, description: "s" }]),
      { value: "no", label: "No, skip it", description: "n" },
      { value: "note", label: "No, and tell it what to do instead", description: "e" },
    ], question, { y: "yes", ...(prefix ? { a: "remember" } : {}), ...(asked.canStopAsking ? { s: "always" } : {}), n: "no", e: "note" });
    working("Thinking");
    cards.find((c) => !c.done && c.name === call.name)?.restart();
    if (answer === "yes") return true;
    if (answer === "remember" && prefix) {
      host.setAllowed([...new Set([...host.allowed(), ...asked.rememberAll!])]);
      say(dim(`${prefix} ${asked.rememberAll!.length > 1 ? "are" : "is"} always allowed now. /permissions lists what you have allowed.`));
      return true;
    }
    if (answer === "always") {
      always.add(asked.key);
      return true;
    }
    return answer === "note" ? noteInstead() : "";
  };

  /** After a task that changed files: what changed and what shows it works, in a box of its own. */
  const showReceipt = () => {
    let receipt: ReturnType<NonNullable<TuiHost["receipt"]>>;
    try {
      receipt = host.receipt?.();
    } catch {
      return;
    }
    if (!receipt) return;
    const colour = receipt.proved ? green : yellow;
    const width = Math.max(...receipt.rows.map((r) => r.label.length));
    endBlock();
    // The receipt is stamped in: its rows arrive one after another.
    const born = Date.now();
    const lines = receipt.rows.flatMap((r) => r.lines.map(spelled).map((line, i) => `${dim((i ? "" : r.label).padEnd(width))}  ${r.label === "Result" ? colour(bold(line)) : line}`));
    insert(new Panel(colour(bold(receipt.testFirst ?? receipt.proved ? "Receipt ✓" : "Receipt")), colour, () => lines.map((line, i) => (i < Math.ceil(arrived(born, 450) * lines.length) ? line : ""))));
    animate(500);
  };

  const send = (text: string) => (running = work(text));
  const work = async (text: string) => {
    busy = true;
    task = text;
    endBlock();
    cards = [];
    showUser(text === host.initPrompt ? "/init" : text);
    startedAt = Date.now();
    working("Thinking");
    loader.start();
    // With motion on the line is redrawn often enough for the light to cross it and for running tools to pulse.
    steps = 0;
    meter.reset();
    panel.reset();
    setEdge((text) => comet(text));
    ticker = setInterval(() => working(), motion() ? 60 : 1000);
    terminal.setProgress(true);
    compose();
    turn = new AbortController();
    const agent = session.agent;
    let ended: "ok" | "bad" | "work" = "work";
    try {
      const run = agent.run(text, turn.signal, fresh ? session.front() : undefined);
      // The message is in the conversation from here on, so nothing typed is lost whatever happens next.
      keep(true);
      const result = await run;
      fresh = false;
      spent.set(agent, result.summary);
      if (result.status === "aborted") say(dim("Interrupted. The conversation is kept; type to carry on."));
      else if (result.error) say(red(`${result.status}: ${clean(result.error)}`));
      else if (result.status === "max_turns") say(yellow(`Stopped at the turn limit after ${result.summary.turns} model calls. Type "continue" to carry on. To change the limit: the Turn limit row in /settings, or keyser config set turns off.`));
      else if (result.status !== "done" && result.status !== "max_cost") say(yellow(`Stopped: ${result.status.replace("_", " ")}.`));
      ended = result.error ? "bad" : result.status === "done" ? "ok" : "work";
      if (result.unverified) say(yellow(`⚠ ${host.unverifiedLine(result.unverified)}`));
      keep(cutShort);
      showReceipt();
    } catch (e) {
      say(red(e instanceof Error ? e.message : String(e)));
      ended = "bad";
      keep(cutShort);
    }
    // The edge of the typing box shows how the task ended, then settles.
    const endedAt = Date.now();
    const tone = ended;
    setEdge((text) => fade(text, tone, endedAt, 900));
    animate(1000);
    busy = false;
    turn = undefined;
    settled();
    loader.stop();
    clearInterval(ticker);
    terminal.setProgress(false);
    closePicker?.();
    onNote = undefined;
    compose();
    refresh();
  };

  let closing: Promise<string | undefined> | undefined;
  /** Stops the work, gives the terminal back and saves. Says what became of the conversation. */
  const close = () => (closing ??= (async () => {
    turn?.abort(new Error("interrupted"));
    loader.stop();
    clearInterval(ticker);
    // First of all, since whoever ends the program may not wait for the rest.
    if (busy) keep(true);
    tui.stop();
    await Promise.race([running, new Promise((r) => setTimeout(r, STOPPING_MS))]);
    // There may be room again by now.
    if (unsaved) keep(false);
    if (unsaved) return `This conversation could not be saved: ${unsaved}.`;
    return task || host.resumedTitle ? "This conversation is saved. To carry on with it: keyser -c" : undefined;
  })());
  host.onLeaving?.(() => {
    cutShort = busy;
    return close();
  });
  const quit = () => void close().then((said) => {
    if (said) terminal.write(`${unsaved ? yellow(said) : dim(said)}\r\n`);
    finish(0);
  });

  /** Work that was cut off, by a crash or a closed window, is offered again as the session opens. */
  const offerToCarryOn = async () => {
    const last = host.cutOff;
    if (!last && !host.resumedCutOff) return;
    const asked = pick("", [
      { value: "go", label: "Carry on", description: "the agent goes on from where it stopped" },
      ...(last ? [{ value: "open", label: "Open it and wait for me" }] : []),
      { value: "leave", label: last ? "Leave it" : "Not now", description: last ? "it stays saved, under /resume" : "" },
    ], new Panel(yellow(bold(last ? "The last work here was cut off" : "This work was cut off")), yellow, () => [
      ...(last ? [bold(last.title || "(untitled)"), ""] : []),
      dim(`Keyser stopped in the middle of it${last ? `, ${when(last.updated)}` : ""}. Everything up to then is kept.`),
    ]));
    // Someone who starts typing wants something else, and their words go in the box.
    typeInPicker = (data) => {
      if (data < " " && !data.startsWith("\x1b[200~")) return false;
      closePicker?.();
      editor.handleInput(data);
      return true;
    };
    const answer = await asked;
    try {
      if (answer === "leave") host.settle?.(last?.id ?? "");
      if (answer !== "go" && answer !== "open") return;
      if (last) {
        const title = await host.resume(last.id);
        fresh = false;
        say([dim(`Continuing "${title}".`), ...recap(session.agent.messages)].join("\n"));
      }
      if (answer === "go") void send(CARRY_ON);
    } catch (e) {
      say(red(e instanceof Error ? e.message : String(e)));
    }
  };

  const context: CommandContext = {
    host,
    say,
    pick,
    send,
    clear: () => {
      transcript.clear();
      tui.requestRender(true);
    },
    mode: () => mode,
    look: (key, value) => {
      const took = look(key, value);
      // What was drawn before is drawn again in the new look.
      tui.invalidate();
      tui.requestRender(true);
      return took;
    },
    setMode: (next) => {
      mode = session.approvals = next;
      refresh();
    },
    setInput: (text) => {
      editor.setText(text);
      tui.requestRender();
    },
    setFresh: (value) => {
      fresh = value;
    },
    usage: () => (spent.size ? usageLine([...spent.values()]) : "Nothing used yet."),
    recap: () => recap(session.agent.messages),
    quit,
  };

  const command = async (line: string) => {
    const parsed = parseCommand(line);
    if (!parsed) return say(`There is no command ${line.split(/\s/)[0]}. Type /help.`);
    if (busy && !ANY_TIME.has(parsed.command.name)) return say(`/${parsed.command.name} has to wait until the agent stops. Press Esc to interrupt it.`);
    try {
      await parsed.command.run(parsed.arg, context);
    } catch (e) {
      say(red(e instanceof Error ? e.message : String(e)));
    }
    refresh();
  };

  editor.onSubmit = (raw) => {
    const text = raw.trim();
    if (!text) return;
    editor.setText("");
    editor.addToHistory(text);
    if (onNote) return onNote(text);
    if (text.startsWith("/")) return void command(text);
    if (busy) {
      session.agent.steer(text);
      host.heard?.(text);
      keep(true);
      const answer = [...above, ...(block ? [block] : [])];
      showUser(text, session.agent.steerHint ?? "(the agent sees this before its next step)");
      above = answer;
      return;
    }
    void send(text);
  };

  tui.addInputListener((data) => {
    if (hotkeys && chooseHotkey && data.length === 1 && hotkeys[data.toLowerCase()]) {
      chooseHotkey(hotkeys[data.toLowerCase()]!);
      return { consume: true };
    }
    if (typeInPicker) {
      if (matchesKey(data, "escape")) {
        closePicker?.();
        return { consume: true };
      }
      if (typeInPicker(data)) return { consume: true };
    }
    if (matchesKey(data, "ctrl+c")) {
      if (editor.getText()) editor.setText("");
      else if (Date.now() - lastCtrlC < 1500) quit();
      else {
        lastCtrlC = Date.now();
        if (busy) turn?.abort(new Error("interrupted"));
        else say(dim("Press Ctrl+C again to quit."));
      }
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+d") && !editor.getText() && !busy) {
      quit();
      return { consume: true };
    }
    if (matchesKey(data, "shift+tab")) {
      const next = nextMode(mode);
      // Where no sandbox holds commands, "never ask" is confirmed first, the same as in /permissions. While another
      // question is on screen there is nowhere to ask, so the key steps past it.
      const risky = next === "full-auto" && !session.commandsSandboxed && !session.ownRules;
      if (risky && closePicker) mode = session.approvals = nextMode(next);
      else if (risky) void confirmUnprotected(pick).then((off) => { mode = session.approvals = off ? next : nextMode(next); refresh(); });
      else mode = session.approvals = next;
      refresh();
      return { consume: true };
    }
    if (matchesKey(data, "escape") && busy && !closePicker && !editor.isShowingAutocomplete()) {
      turn?.abort(new Error("interrupted"));
      return { consume: true };
    }
    return undefined;
  });

  return new Promise<number>((resolve) => {
    finish = resolve;
    const safety = session.ownRules ? `${session.ownRules} apply` : mode === "full-auto" ? yellow("never asks before acting") : session.commandsSandboxed ? "commands run in a sandbox" : mode === "ask" ? "asks before every change" : "asks before each command";
    tui.addChild(new Spacer(1));
    tui.addChild(welcome({ version: host.version, model: session.model, folder: shortPath(session.cwd), branch, safety }, Date.now()));
    animate(WELCOME_MS);
    // The greeting stays when /new clears the conversation.
    if (host.resumedTitle) {
      tui.addChild(new Text(dim(`Continuing "${host.resumedTitle}"`), 1, 1));
      for (const line of recap(session.agent.messages)) tui.addChild(new Text(line, 1, 0));
      tui.addChild(new Spacer(1));
    }
    tui.addChild(transcript);
    // The box to type in and the status lines go under it, from the first moment.
    compose();
    refresh();
    tui.start();
    if (host.firstTask?.trim()) {
      if (host.cutOff) say(dim(`The last conversation here, "${host.cutOff.title}", was cut off in the middle of its work. /resume opens it.`));
      void send(host.firstTask);
    } else void offerToCarryOn();
  });
}

/** The last few exchanges of a continued conversation, one line each, so the user can see where it stood. */
export function recap(messages: Message[], last = 6): string[] {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.role === "user") lines.push(`${accent("▌")} ${brief(m.typed && m.text.endsWith(m.typed) ? m.typed : (m.text.split("\n\n").pop() ?? m.text))}`);
    else if (m.role === "assistant" && m.text.trim()) lines.push(`  ${dim(brief(m.text))}`);
  }
  return lines.slice(-last);
}

const brief = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 100 ? `${line.slice(0, 100)}…` : line;
};
