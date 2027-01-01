// First-time setup as one screen that stays put. A rail across the top shows where you are, the answers so far sit
// under it, and the question for the current step is below them. Going back removes the last answer instead of
// printing the question again further down the terminal.
import { Input, ProcessTerminal, SelectList, matchesKey, visibleWidth, type Component, type Terminal } from "@earendil-works/pi-tui";
import { Screen } from "../style/screen.ts";
import { arrived, glyph, motion, pulse, shimmer, spinner } from "../style/motion.ts";
import type { Choice } from "./prompt.ts";
import { accent, accent2, bold, dim, green, red, selectTheme, yellow } from "../style/theme.ts";

/** What a question resolves with when the user asks for the step before. */
export const BACK = Symbol("back");
export type Answer<T> = T | typeof BACK | undefined;

export interface Ask {
  /** A line or two under the question: where to find a key, what a choice means. */
  note?: string;
  /** What went wrong on the last try. Shown in red above the question, with what to do about it. */
  error?: { what: string; fix?: string };
  /** False on the first step, where there is nothing to go back to. */
  back?: boolean;
}

/** The rail: every step in a row, finished ones filled, the current one marked. Narrow windows get the short form. */
export function rail(steps: string[], at: number, width: number, now: number = Date.now()): string {
  const done = glyph("●", "*");
  const here = motion() ? pulse(now) : glyph("◉", ">");
  const todo = glyph("○", "o");
  const link = glyph("──", "--");
  const mark = (i: number) => (i < at ? green(done) : i === at ? accent(here) : dim(todo));
  const name = (i: number) => (i < at ? dim(steps[i]!) : i === at ? bold(steps[i]!) : dim(steps[i]!));
  const full = steps.map((_, i) => `${mark(i)} ${name(i)}`).join(dim(` ${link} `));
  if (visibleWidth(full) <= width) return full;
  // Too narrow for the names: the marks alone, with the current step spelled out.
  const short = `${steps.map((_, i) => mark(i)).join(" ")}  ${dim(`step ${Math.min(at + 1, steps.length)} of ${steps.length}`)}`;
  const withName = at < steps.length ? `${short}${dim(" · ")}${bold(steps[at]!)}` : short;
  return visibleWidth(withName) <= width ? withName : short;
}

const clip = (text: string, width: number): string => {
  if (visibleWidth(text) <= width) return text;
  // Cut on plain characters only; the lines given here carry colour around whole words, never inside the cut.
  let out = "";
  let seen = 0;
  for (let i = 0; i < text.length && seen < width - 1; i++) {
    if (text[i] === "\x1b") {
      const end = text.indexOf("m", i);
      out += text.slice(i, end + 1);
      i = end;
      continue;
    }
    out += text[i];
    seen++;
  }
  return `${out}…\x1b[0m`;
};

const wrap = (text: string, width: number): string[] => {
  const lines: string[] = [];
  for (const part of text.split("\n")) {
    let line = "";
    for (const word of part.split(" ")) {
      if (line && visibleWidth(`${line} ${word}`) > width) {
        lines.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    lines.push(line);
  }
  return lines;
};

/** Everything above the question: logo, rail, answers so far, and the trouble with the last try if there was any. */
class Head implements Component {
  born = Date.now();
  constructor(private readonly w: Wizard) {}
  invalidate(): void {}
  render(width: number): string[] {
    const inner = Math.max(20, width - 2);
    const t = arrived(this.born, 500);
    const chevron = t < 0.5 ? ["  ", "  "] : t < 1 ? [" ▄", " ▀"] : ["▄▀", "▀▄"];
    const title = this.w.finished ? `${bold("keyser is ready")}` : `${bold("Welcome to keyser")}  ${dim(this.w.subtitle)}`;
    const lines = [
      "",
      ` ${accent("█")}${accent2(glyph(chevron[0]!, "/"))}  ${clip(title, inner - 5)}`,
      ` ${accent("█")}${accent2(glyph(chevron[1]!, "\\"))}  ${rail(this.w.steps, this.w.finished ? this.w.steps.length : this.w.at, inner - 5)}`,
      "",
    ];
    for (const [step, text] of this.w.answers) lines.push(clip(` ${green(glyph("✓", "+"))} ${dim(step.padEnd(13))}${text}`, inner));
    if (this.w.answers.length) lines.push("");
    const error = this.w.error;
    if (error) {
      wrap(error.what, inner - 4).forEach((line, i) => lines.push(` ${i ? " " : red(glyph("✗", "x"))} ${red(line)}`));
      if (error.fix) for (const line of wrap(error.fix, inner - 4)) lines.push(`   ${line}`);
      lines.push("");
    }
    return lines;
  }
}

/** The question itself, and the note under it. */
class Question implements Component {
  constructor(private readonly w: Wizard, private readonly text: string, private readonly note?: string) {}
  invalidate(): void {}
  render(width: number): string[] {
    const inner = Math.max(20, width - 2);
    const lines = wrap(`${accent(this.w.steps[this.w.at] ?? "")}  ${bold(this.text)}`, inner).map((l) => ` ${l}`);
    if (this.note) for (const line of wrap(this.note, inner)) lines.push(` ${dim(line)}`);
    lines.push("");
    return lines;
  }
}

/** One line that changes on its own: the spinner while something is checked, or the key hints. */
class Line implements Component {
  constructor(private readonly text: () => string) {}
  invalidate(): void {}
  render(width: number): string[] {
    return [clip(` ${this.text()}`, Math.max(20, width - 1))];
  }
}

/** A typed answer. A secret is shown as dots with its length, so a paste can be seen to have arrived. */
class Field implements Component {
  focused = true;
  readonly input = new Input();
  constructor(private readonly secret: boolean, private readonly placeholder: string) {}
  invalidate(): void {}
  handleInput(data: string): void {
    this.input.handleInput(data);
  }
  render(width: number): string[] {
    const value = this.input.getValue().trim();
    const caret = accent(glyph("▌", "_"));
    const room = Math.max(8, width - 8);
    let shown: string;
    if (!value) shown = `${caret}${dim(this.placeholder)}`;
    else if (this.secret) shown = `${glyph("•", "*").repeat(Math.min(value.length, room - 18))}${caret} ${dim(`${value.length} characters`)}`;
    else shown = `${value.slice(-room)}${caret}`;
    return [` ${accent(glyph("›", ">"))} ${shown}`, ""];
  }
}

export class Wizard {
  at = 0;
  finished = false;
  answers: [string, string][] = [];
  error: Ask["error"];
  private tui: Screen | undefined;
  private body: Component[] = [];
  private head = new Head(this);
  private timer: ReturnType<typeof setInterval> | undefined;
  private unlisten: (() => void) | undefined;

  constructor(readonly steps: string[], readonly subtitle = "A minute of setup, then you are working.", private readonly terminal: () => Terminal = () => new ProcessTerminal()) {}

  private open(): Screen {
    if (this.tui) return this.tui;
    const tui = new Screen(this.terminal());
    tui.addChild(this.head);
    tui.start();
    // The rail's mark and the logo move; a slow tick is enough for both.
    if (motion()) this.timer = setInterval(() => tui.requestRender(), 140);
    this.tui = tui;
    return tui;
  }

  private show(parts: Component[], focus?: Component, keys?: (data: string) => boolean): void {
    const tui = this.open();
    for (const part of this.body) tui.removeChild(part);
    this.unlisten?.();
    this.body = parts;
    for (const part of parts) tui.addChild(part);
    tui.setFocus(focus ?? null);
    this.unlisten = keys ? tui.addInputListener((data) => (keys(data) ? { consume: true } : undefined)) : undefined;
    tui.requestRender();
  }

  /** Moves to a step. Answers given at that step or after it are forgotten, so going back shows only what still holds. */
  go(step: number): void {
    this.at = step;
    this.answers = this.answers.filter(([name]) => this.steps.indexOf(name) < step);
  }

  /** Records what a step settled on. */
  answer(text: string, step: string = this.steps[this.at]!): void {
    this.answers = [...this.answers.filter(([name]) => name !== step), [step, text]];
    this.error = undefined;
  }

  /** One choice from a list. Typing narrows it; left arrow or Esc goes back a step. */
  pick(question: string, choices: Choice[], ask: Ask = {}): Promise<Answer<string>> {
    this.error = ask.error;
    const canGoBack = ask.back !== false;
    return new Promise((resolve) => {
      let filter = "";
      const matching = () => choices.filter((c) => `${c.label} ${c.description ?? ""}`.toLowerCase().includes(filter.toLowerCase()));
      const hint = new Line(() => dim(filter ? `matching "${filter}" · backspace clears` : `↑↓ move · enter choose${canGoBack ? " · ← back" : ""} · type to narrow · ctrl+c stop`.replaceAll("↑↓", glyph("↑↓", "up/down")).replaceAll("←", glyph("←", "left"))));
      const header = new Question(this, question, ask.note);
      const build = () => {
        const list = new SelectList(matching(), Math.min(10, Math.max(3, choices.length)), selectTheme, { minPrimaryColumnWidth: 20, maxPrimaryColumnWidth: 54 });
        list.onSelect = (item) => resolve(item.value);
        list.onCancel = () => resolve(canGoBack ? BACK : undefined);
        return list;
      };
      const draw = () => {
        const list = build();
        this.show([header, list, new Line(() => ""), hint], list, (data) => {
          if (matchesKey(data, "ctrl+c")) return resolve(undefined), true;
          if (matchesKey(data, "left") && canGoBack && !filter) return resolve(BACK), true;
          const erase = matchesKey(data, "backspace");
          if (erase || (data.length === 1 && data >= " " && data !== "\x7f")) {
            filter = erase ? filter.slice(0, -1) : filter + data;
            draw();
            return true;
          }
          return false;
        });
      };
      draw();
    });
  }

  /** A typed answer: a key (hidden) or a name. Esc goes back a step. */
  type(question: string, ask: Ask & { secret?: boolean; placeholder?: string } = {}): Promise<Answer<string>> {
    this.error = ask.error;
    return new Promise((resolve) => {
      const field = new Field(Boolean(ask.secret), ask.placeholder ?? "");
      field.input.onSubmit = (value) => {
        if (value.trim()) resolve(value.trim());
      };
      const hint = new Line(() => dim(`enter to continue${ask.back === false ? "" : " · esc back"} · ctrl+c stop`));
      this.show([new Question(this, question, ask.note), field, hint], field, (data) => {
        if (matchesKey(data, "ctrl+c")) return resolve(undefined), true;
        if (matchesKey(data, "escape")) return resolve(ask.back === false ? undefined : BACK), true;
        return false;
      });
    });
  }

  /** Shows a moving line while `work` runs, such as a key being checked. Ctrl+C is ignored until it settles. */
  async busy<T>(text: string, work: Promise<T>): Promise<T> {
    this.error = undefined;
    const { frames, intervalMs } = spinner();
    const started = Date.now();
    const line = new Line(() => `${accent(frames[Math.floor((Date.now() - started) / intervalMs) % frames.length]!)} ${shimmer(text)} ${dim(`${Math.floor((Date.now() - started) / 1000)}s${Date.now() - started > 6000 ? " · slow to answer, still trying" : ""}`)}`);
    this.show([line, new Line(() => "")], undefined, () => true);
    const tick = setInterval(() => this.tui?.requestRender(), intervalMs);
    try {
      return await work;
    } finally {
      clearInterval(tick);
    }
  }

  /**
   * Hands the terminal to something that prints and reads on its own, such as a browser sign-in. The screen so far
   * stays above it; the wizard draws itself again underneath when that is done.
   */
  async outside<T>(title: string, work: () => Promise<T>): Promise<T> {
    this.show([new Line(() => `${accent(this.steps[this.at] ?? "")}  ${bold(title)}`), new Line(() => "")]);
    this.close();
    try {
      return await work();
    } finally {
      this.head = new Head(this);
      this.head.born = 0;
    }
  }

  /** Leaves the finished screen in the terminal and gives the keyboard back. */
  finish(lines: string[] = []): void {
    this.finished = true;
    this.error = undefined;
    this.show(lines.map((text) => new Line(() => text)));
    this.close();
  }

  /** Stops where it is: the answers so far stay on screen with `reason` under them. */
  stop(reason: string): void {
    this.show([new Line(() => yellow(reason)), new Line(() => "")]);
    this.close();
  }

  private close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.unlisten?.();
    this.unlisten = undefined;
    this.tui?.renderNow();
    this.tui?.stop();
    this.tui = undefined;
    this.body = [];
  }
}
