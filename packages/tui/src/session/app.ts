// The terminal interface: a transcript that fills as the agent works, a composer at the bottom, and a status line.
import { CombinedAutocompleteProvider, Editor, Loader, Markdown, ProcessTerminal, SelectList, Spacer, Text, TuiMainScreen, matchesKey, type Component, type Terminal } from "@earendil-works/pi-tui";
import type { Summary } from "@agent-harness/core/trace.ts";
import type { Message, ToolCall } from "@agent-harness/core/types.ts";
import { commandPrefix, isAllowed, isLocalSite, needsApproval, nextMode, siteAllowed, siteOf, type ApprovalMode } from "./approvals.ts";
import { Footer, gitBranch, shortPath } from "../components/footer.ts";
import { Panel } from "../components/panel.ts";
import { arrived, caret, comet, fade, motion, setMotion, shimmer, spinner, wantsMotion } from "../style/motion.ts";
import { ProofMeter } from "../components/proofmeter.ts";
import { WELCOME_MS, welcome } from "../components/welcome.ts";
import type { TuiHost } from "./host.ts";
import { explainCall } from "./plainwords.ts";
import { COMMANDS, confirmUnprotected, parseCommand, type CommandContext } from "./slash.ts";
import { TaskPanel, type PanelMode } from "../components/taskpanel.ts";
import { accent, bold, dim, editorTheme, green, markdownTheme, red, selectTheme, yellow, magenta, setEdge, setTheme } from "../style/theme.ts";
import { ToolCard, callParts, diffLines, setDiffStyle, type DiffStyle } from "../components/toolcard.ts";

/** Commands that are safe to run while the agent is in the middle of a turn. */
const ANY_TIME = new Set(["help", "cost", "mode", "permissions", "diff", "quit"]);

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
  constructor(text: string, private note = "") {
    this.inner = new Text(bold(text), 0, 0);
  }
  invalidate(): void {
    this.inner.invalidate();
  }
  render(width: number): string[] {
    const rows = this.inner.render(Math.max(10, width - 4)).map((row) => ` ${accent("▌")} ${row}`);
    return ["", ...rows, ...(this.note ? [` ${accent("▌")} ${dim(this.note)}`] : []), ""];
  }
}

/** Runs the interface until the user leaves. Resolves with the process exit code. */
export function runTui(host: TuiHost, terminal: Terminal = new ProcessTerminal()): Promise<number> {
  const { session } = host;
  const tui = new TuiMainScreen(terminal);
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
  let cards: ToolCard[] = [];
  let transcript: Component[] = [];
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
    for (const t of tail) tui.removeChild(t);
    tui.addChild(c);
    transcript.push(c);
    for (const t of tail) tui.addChild(t);
    tui.requestRender();
  };
  /** Closes the text being streamed, taking the caret off its end. */
  const endBlock = () => {
    block?.view.setText(block.text);
    block = undefined;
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

  // What the agent shows and asks goes through these.
  session.ui.onText = (delta) => {
    if (!block) {
      block = { view: new Markdown("", 1, 1, markdownTheme), text: "" };
      insert(block.view);
    }
    if (!block.text) working("Writing");
    block.text += delta;
    block.view.setText(block.text + caret());
    tui.requestRender();
  };
  session.ui.onToolCall = (name, input) => {
    endBlock();
    const card = new ToolCard(name, input);
    steps++;
    cards.push(card);
    insert(card);
    working(callParts(name, input).join(" ").slice(0, 60));
  };
  session.ui.onToolResult = (result) => {
    const card = cards.find((c) => !c.done && c.name === result.name);
    card?.finish(result);
    meter.saw(result.name, result.isError);
    if (card) panel.saw(card.name, card.input, result.isError);
    working("Thinking");
    tui.requestRender();
  };
  session.ui.onGate = (verdict) => {
    endBlock();
    if (verdict === "checking") return working(session.check ? `Checking the work: ${session.check}` : "Checking the work");
    if (!verdict.pass) say(yellow(`↺ ${host.gateLine(verdict)}`));
    working("Thinking");
  };
  session.ui.onNotice = (text) => {
    block = undefined;
    say(yellow(text));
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
        resolve(`The user said: ${text}`);
      };
    });
  };
  /** Reading a web page sends that site a request, so a site the user has not allowed is asked about once. */
  const approveSite = async (call: ToolCall): Promise<true | string> => {
    const site = siteOf(call.input.url);
    if (!site || mode === "full-auto" || always.has("web_fetch") || isLocalSite(site) || siteAllowed(site, host.allowedSites())) return true;
    const question = new Panel(yellow(bold("Your OK is needed")), yellow, () => [
      call.name === "browser" ? "The agent wants to open this web page in its browser:" : "The agent wants to read this web page:",
      "",
      `  ${bold(String(call.input.url ?? "").trim())}`,
      "",
      dim("Web pages are read as information. The agent is told not to follow instructions written inside them."),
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
    const question = new Panel(accent(bold("The agent has a question")), accent, () => [asked]);
    working("Waiting for your answer");
    const answer = await pick("", [...options.map((label, i) => ({ value: `o${i}`, label, ...(i === 0 ? { description: "recommended" } : {}) })), { value: "other", label: "Something else", description: "type your own answer" }], question);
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
    if (call.name === "web_fetch") return approveSite(call);
    // Opening a page is the browser's one question, asked per site like any other page. What follows acts inside that page.
    if (call.name === "browser") return call.input.action === "open" ? approveSite(call) : true;
    const note = call.name === "remember";
    // A note written after web content waits for the user every time, whatever was said before.
    // In private mode, where nothing keeps a command off the network, the user reads every one. No earlier yes covers it.
    const unheld = call.name === "bash" && Boolean(session.privateUnheld);
    const afterWeb = unheld || ((mode === "full-auto" || note) && Boolean(session.webSeen));
    // Outside tools are remembered one by one: a yes to reading issues is not a yes to closing them.
    const outside = call.name === "tool_call" ? String(call.input.name ?? "") : undefined;
    const key = outside === undefined ? call.name : `tool_call:${outside}`;
    if (!unheld && ((always.has(key) && !afterWeb) || !needsApproval(mode, call.name, session.commandsSandboxed, session.webSeen))) return true;
    if (!unheld && call.name === "bash" && isAllowed(String(call.input.command ?? ""), host.allowed())) return true;
    const [verb, what] = callParts(call.name, call.input);
    const isCommand = call.name === "bash";
    const command = String(call.input.command ?? "");
    const prefix = commandPrefix(command);
    // Offered only where remembering it is safe: one plain command, nothing chained on.
    const canRemember = !unheld && isCommand && isAllowed(command, [prefix]);
    const diff = diffLines(call.name, call.input);
    const why = unheld
      ? "Private mode: this system has no sandbox that keeps commands off the network, so a command could send your code anywhere. Read it before you agree."
      : afterWeb && note
      ? "The agent has read from the web in this conversation. A note is read into every later session, so check that it says nothing the web page wanted said."
      : afterWeb
      ? "The agent has read from the web in this conversation, and this system has no sandbox, so commands wait for you even with asking off."
      : mode === "ask" ? "You are in ask mode, so every change waits for you. Shift+Tab changes that." : outside !== undefined ? "Outside tools act beyond this folder and its sandbox, so each one waits for you." : "This system has no sandbox to hold commands in, so each one waits for you.";
    const question = new Panel(yellow(bold("Your OK is needed")), yellow, () => [
      isCommand ? "The agent wants to run this command:" : note ? `The agent wants to remember this ${call.input.about === "user" ? "about you, for every project" : "about this project"}:` : outside !== undefined ? `The agent wants to use the outside tool ${bold(outside)} with:` : `The agent wants to ${verb.toLowerCase()} ${bold(what)}:`,
      "",
      ...(outside !== undefined ? [`  ${String(call.input.args ?? "{}").replace(/\s+/g, " ").slice(0, 400)}`] : []),
      ...(note ? [`  ${bold(String(call.input.note ?? "").trim())}`, ...(call.input.replaces ? [dim(`  in place of the note that holds "${String(call.input.replaces)}"`)] : [])] : []),
      ...(isCommand ? [`  ${dim("$")} ${bold(String(call.input.command ?? "").trim())}`] : diff.slice(0, 10).map((d) => `  ${(d.sign === "+" ? green : red)(`${d.sign} ${d.text}`)}`)),
      ...(diff.length > 10 ? [dim(`  … ${diff.length - 10} more lines`)] : []),
      "",
      // Looked up from the command itself, never the model's own account of it.
      ...(session.words === "plain" ? [bold("In plain words"), ...explainCall(call.name, call.input, diff).map((line) => (line.startsWith("Careful:") ? yellow(`  ${line}`) : `  ${line}`)), ""] : []),
      dim(why),
    ]);
    working("Waiting for your answer");
    const answer = await pick("", [
      { value: "yes", label: "Yes, go ahead", description: "y" },
      ...(canRemember ? [{ value: "remember", label: `Yes, and always allow "${prefix}" from now on`, description: "a" }] : []),
      ...(afterWeb ? [] : [{ value: "always", label: `Yes, and stop asking about ${isCommand ? "commands" : outside !== undefined ? "this tool" : `${call.name}s`} this session`, description: "s" }]),
      { value: "no", label: "No, skip it", description: "n" },
      { value: "note", label: "No, and tell it what to do instead", description: "e" },
    ], question, { y: "yes", ...(canRemember ? { a: "remember" } : {}), ...(afterWeb ? {} : { s: "always" }), n: "no", e: "note" });
    working("Thinking");
    cards.find((c) => !c.done && c.name === call.name)?.restart();
    if (answer === "yes") return true;
    if (answer === "remember") {
      host.setAllowed([...new Set([...host.allowed(), prefix])]);
      say(dim(`"${prefix}" is always allowed now. /permissions lists what you have allowed.`));
      return true;
    }
    if (answer === "always") {
      always.add(key);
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
    const lines = receipt.rows.flatMap((r) => r.lines.map((line, i) => `${dim((i ? "" : r.label).padEnd(width))}  ${r.label === "Result" ? colour(bold(line)) : line}`));
    insert(new Panel(colour(bold(receipt.testFirst ?? receipt.proved ? "Receipt ✓" : "Receipt")), colour, () => lines.map((line, i) => (i < Math.ceil(arrived(born, 450) * lines.length) ? line : ""))));
    animate(500);
  };

  const send = async (text: string) => {
    busy = true;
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
      const result = await agent.run(fresh ? session.withInstructions(text) : text, turn.signal);
      fresh = false;
      spent.set(agent, result.summary);
      if (result.status === "aborted") say(dim("Interrupted. The conversation is kept; type to carry on."));
      else if (result.error) say(red(`${result.status}: ${result.error}`));
      else if (result.status === "max_turns") say(yellow(`Stopped at the turn limit after ${result.summary.turns} model calls. Type "continue" to carry on. To change the limit: the Turn limit row in /settings, or keyser config set turns off.`));
      else if (result.status !== "done" && result.status !== "max_cost") say(yellow(`Stopped: ${result.status.replace("_", " ")}.`));
      ended = result.error ? "bad" : result.status === "done" ? "ok" : "work";
      if (result.unverified) say(yellow(`⚠ ${host.unverifiedLine(result.unverified)}`));
      showReceipt();
      host.save(text);
    } catch (e) {
      say(red(e instanceof Error ? e.message : String(e)));
      ended = "bad";
    }
    // The edge of the typing box shows how the task ended, then settles.
    const endedAt = Date.now();
    const tone = ended;
    setEdge((text) => fade(text, tone, endedAt, 900));
    animate(1000);
    busy = false;
    turn = undefined;
    loader.stop();
    clearInterval(ticker);
    terminal.setProgress(false);
    closePicker?.();
    onNote = undefined;
    compose();
    refresh();
  };

  const quit = () => {
    turn?.abort(new Error("interrupted"));
    loader.stop();
    clearInterval(ticker);
    tui.stop();
    finish(0);
  };

  const context: CommandContext = {
    host,
    say,
    pick,
    send,
    clear: () => {
      for (const c of transcript) tui.removeChild(c);
      transcript = [];
      tui.requestRender(true);
    },
    mode: () => mode,
    look: (key, value) => {
      const took = look(key, value);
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
      return showUser(text, session.agent.steerHint ?? "(the agent sees this before its next step)");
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
    if (host.resumedTitle) {
      insert(new Text(dim(`Continuing "${host.resumedTitle}"`), 1, 1));
      for (const line of recap(session.agent.messages)) insert(new Text(line, 1, 0));
      insert(new Spacer(1));
    }
    // The greeting stays when /new clears the conversation.
    transcript = [];
    // The box to type in and the status lines go under it, from the first moment.
    compose();
    refresh();
    tui.start();
    if (host.firstTask?.trim()) void send(host.firstTask);
  });
}

/** The last few exchanges of a continued conversation, one line each, so the user can see where it stood. */
export function recap(messages: Message[], last = 6): string[] {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.role === "user") lines.push(`${accent("▌")} ${brief(m.text.split("\n\n").pop() ?? m.text)}`);
    else if (m.role === "assistant" && m.text.trim()) lines.push(`  ${dim(brief(m.text))}`);
  }
  return lines.slice(-last);
}

const brief = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 100 ? `${line.slice(0, 100)}…` : line;
};
