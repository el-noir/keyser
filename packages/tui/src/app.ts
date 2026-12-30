// The terminal interface: a transcript that fills as the agent works, a composer at the bottom, and a status line.
import { CombinedAutocompleteProvider, Editor, Loader, Markdown, ProcessTerminal, SelectList, Text, TuiMainScreen, matchesKey, type Component } from "@earendil-works/pi-tui";
import type { Agent } from "@agent-harness/core/agent.ts";
import type { Summary } from "@agent-harness/core/trace.ts";
import type { Message, ToolCall } from "@agent-harness/core/types.ts";
import { MODE_HELP, needsApproval, nextMode, type ApprovalMode } from "./approvals.ts";
import type { TuiHost } from "./host.ts";
import { COMMANDS, parseCommand, type CommandContext } from "./slash.ts";
import { bold, cyan, dim, editorTheme, markdownTheme, red, selectTheme, yellow } from "./theme.ts";
import { ToolCard, describeCall } from "./toolcard.ts";

/** Commands that are safe to run while the agent is in the middle of a turn. */
const ANY_TIME = new Set(["help", "cost", "mode", "diff", "quit"]);

const count = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

/** Tokens and cost of every agent used in this sitting, in words. */
export function usageLine(summaries: Summary[]): string {
  const input = summaries.reduce((n, s) => n + s.input_tokens, 0);
  const output = summaries.reduce((n, s) => n + s.output_tokens, 0);
  const priced = summaries.filter((s) => s.cost_usd !== null);
  const cost = priced.length ? ` · $${priced.reduce((n, s) => n + (s.cost_usd ?? 0), 0).toFixed(4)}` : "";
  return `${count(input)} in · ${count(output)} out${cost}`;
}

/** Runs the interface until the user leaves. Resolves with the process exit code. */
export function runTui(host: TuiHost): Promise<number> {
  const { session } = host;
  const tui = new TuiMainScreen(new ProcessTerminal());
  const editor = new Editor(tui, editorTheme);
  const status = new Text("", 1, 0);
  const loader = new Loader(tui, cyan, dim, "Working · Esc to interrupt");
  editor.setAutocompleteProvider(new CombinedAutocompleteProvider(COMMANDS.map((c) => ({ name: c.name, description: c.description, ...(c.argumentHint ? { argumentHint: c.argumentHint } : {}) })), session.cwd));

  let mode: ApprovalMode = session.approvals;
  let busy = false;
  let fresh = !host.resumedTitle;
  let turn: AbortController | undefined;
  let block: { view: Markdown; text: string } | undefined;
  let cards: ToolCard[] = [];
  let transcript: Component[] = [];
  let tail: Component[] = [editor, status];
  let onNote: ((text: string) => void) | undefined;
  let closePicker: (() => void) | undefined;
  let lastCtrlC = 0;
  const always = new Set<string>();
  const spent = new Map<Agent, Summary>();
  let finish: (code: number) => void = () => {};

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
  const say = (text: string) => {
    block = undefined;
    insert(new Text(text, 1, 1));
  };
  const showUser = (text: string, note = "") => say(`${cyan("›")} ${text}${note ? dim(`  ${note}`) : ""}`);
  const refresh = () => {
    const used = spent.size ? ` · ${usageLine([...spent.values()])}` : "";
    status.setText(dim(`${session.model} · ${mode}${mode === "full-auto" ? yellow(" (never asks)") : ""} · ${session.sandboxNote}${used}`));
    tui.requestRender();
  };
  const compose = () => {
    setTail(busy ? [loader, editor, status] : [editor, status]);
    tui.setFocus(editor);
  };

  const pick: CommandContext["pick"] = (title, items) =>
    new Promise((resolve) => {
      const list = new SelectList(items, Math.min(10, items.length), selectTheme);
      const done = (value: string | undefined) => {
        closePicker = undefined;
        compose();
        resolve(value);
      };
      list.onSelect = (item) => done(item.value);
      list.onCancel = () => done(undefined);
      closePicker = () => done(undefined);
      setTail([new Text(bold(title), 1, 0), list, new Text(dim("↑↓ to move · Enter to choose · Esc to cancel"), 1, 0)]);
      tui.setFocus(list);
    });

  // What the agent shows and asks goes through these.
  session.ui.onText = (delta) => {
    if (!block) {
      block = { view: new Markdown("", 1, 1, markdownTheme), text: "" };
      insert(block.view);
    }
    block.text += delta;
    block.view.setText(block.text);
    tui.requestRender();
  };
  session.ui.onToolCall = (name, input) => {
    block = undefined;
    const card = new ToolCard(name, input);
    cards.push(card);
    insert(card);
  };
  session.ui.onToolResult = (result) => {
    cards.find((c) => !c.done && c.name === result.name)?.finish(result);
    tui.requestRender();
  };
  session.ui.approve = async (call: ToolCall) => {
    if (always.has(call.name) || !needsApproval(mode, call.name, session.commandsSandboxed)) return true;
    const answer = await pick(`Allow: ${describeCall(call.name, call.input)}`, [
      { value: "yes", label: "Yes" },
      { value: "always", label: `Yes, and don't ask again for ${call.name} in this session` },
      { value: "no", label: "No" },
      { value: "note", label: "No, and tell the agent what to do instead" },
    ]);
    if (answer === "yes") return true;
    if (answer === "always") {
      always.add(call.name);
      return true;
    }
    if (answer !== "note") return "";
    say(dim("Type what the agent should do instead, then press Enter."));
    return new Promise<string>((resolve) => {
      onNote = (text) => {
        onNote = undefined;
        showUser(text);
        resolve(`The user said: ${text}`);
      };
    });
  };

  const send = async (text: string) => {
    busy = true;
    block = undefined;
    cards = [];
    showUser(text === host.initPrompt ? "/init" : text);
    loader.start();
    compose();
    turn = new AbortController();
    const agent = session.agent;
    try {
      const result = await agent.run(fresh ? session.withInstructions(text) : text, turn.signal);
      fresh = false;
      spent.set(agent, result.summary);
      if (result.status === "aborted") say(dim("Interrupted. The conversation is kept; type to carry on."));
      else if (result.error) say(red(`${result.status}: ${result.error}`));
      else if (result.status !== "done") say(yellow(`Stopped: ${result.status.replace("_", " ")}.`));
      host.save(text);
    } catch (e) {
      say(red(e instanceof Error ? e.message : String(e)));
    }
    busy = false;
    turn = undefined;
    loader.stop();
    closePicker?.();
    onNote = undefined;
    compose();
    refresh();
  };

  const quit = () => {
    turn?.abort(new Error("interrupted"));
    loader.stop();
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
    setMode: (next) => {
      mode = next;
      refresh();
    },
    setFresh: (value) => {
      fresh = value;
    },
    usage: () => (spent.size ? usageLine([...spent.values()]) : "Nothing used yet."),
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
      return showUser(text, "(the agent sees this before its next step)");
    }
    void send(text);
  };

  tui.addInputListener((data) => {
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
      mode = nextMode(mode);
      say(dim(`${mode}: ${MODE_HELP[mode]}.`));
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
    tui.addChild(new Text(`${bold("ah")} ${dim(host.version)}\n${dim(session.cwd)}`, 1, 1));
    if (host.resumedTitle) {
      for (const line of recap(session.agent.messages)) insert(new Text(line, 1, 0));
      insert(new Text(dim(`Continuing "${host.resumedTitle}".`), 1, 1));
    } else insert(new Text(dim("Type a message, or /help for commands."), 1, 0));
    // The greeting stays when /new clears the conversation.
    transcript = [];
    tui.setFocus(editor);
    refresh();
    tui.start();
    if (host.firstTask?.trim()) void send(host.firstTask);
  });
}

/** The last few exchanges of a continued conversation, one line each, so the user can see where it stood. */
export function recap(messages: Message[], last = 6): string[] {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.role === "user") lines.push(`${cyan("›")} ${brief(m.text.split("\n\n").pop() ?? m.text)}`);
    else if (m.role === "assistant" && m.text.trim()) lines.push(`  ${dim(brief(m.text))}`);
  }
  return lines.slice(-last);
}

const brief = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 100 ? `${line.slice(0, 100)}…` : line;
};
