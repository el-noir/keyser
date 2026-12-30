// Movement in the interface: the spinner, the sweep of light across the working line, the pulse on a running tool
// and the way the welcome card arrives. All of it is optional. With motion off every helper returns still text,
// so nothing else in the interface needs to know.
type Env = Record<string, string | undefined>;

let on = false;
let fullColour = false;
let plainGlyphs = false;

/** Whether this terminal should see movement. Off for pipes, CI, dumb terminals and anyone who asked for none. */
export function wantsMotion(env: Env, isTerminal: boolean, setting?: boolean): boolean {
  if (!isTerminal || setting === false) return false;
  if (env.KEYSER_NO_MOTION || env.NO_MOTION || env.CI || env.TERM === "dumb") return false;
  return true;
}

export function setMotion(enabled: boolean, env: Env = process.env, platform: string = process.platform): void {
  on = enabled;
  fullColour = /truecolor|24bit/i.test(env.COLORTERM ?? "") || Boolean(env.WT_SESSION);
  // The classic Windows console (cmd without Windows Terminal) often has a font with no braille dots.
  plainGlyphs = platform === "win32" && !env.WT_SESSION && !env.TERM_PROGRAM;
}

export const motion = (): boolean => on;

const BRAILLE = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const PLAIN = ["|", "/", "-", "\\"];
const PULSE = ["○", "◔", "◑", "◕", "●", "◕", "◑", "◔"];
const PLAIN_PULSE = ["o", "O", "0", "O"];

/** The spinner beside the working line. One still dot when motion is off. */
export function spinner(): { frames: string[]; intervalMs: number } {
  if (!on) return { frames: ["●"], intervalMs: 1000 };
  return plainGlyphs ? { frames: PLAIN, intervalMs: 120 } : { frames: BRAILLE, intervalMs: 80 };
}

/** The mark on a tool that is still running. It fills and empties; still, it is an open circle. */
export function pulse(now: number = Date.now()): string {
  if (!on) return "○";
  const frames = plainGlyphs ? PLAIN_PULSE : PULSE;
  return frames[Math.floor(now / 140) % frames.length]!;
}

/**
 * A band of light that crosses `text` from left to right, once every second and a half or so. In full colour the
 * letters brighten towards the band; with 16 colours the band is three bold letters on a dim line.
 */
export function shimmer(text: string, now: number = Date.now()): string {
  if (!on || !text) return text;
  const letters = [...text];
  const span = letters.length + 10;
  const centre = (Math.floor(now / 55) % span) - 5;
  let out = "";
  for (let i = 0; i < letters.length; i++) {
    const distance = Math.abs(i - centre);
    if (fullColour) {
      // From the resting grey-blue up to near white at the centre of the band.
      const glow = Math.max(0, 1 - distance / 5);
      const mix = (channel: number) => Math.round(SHINE.from[channel]! + (SHINE.to[channel]! - SHINE.from[channel]!) * glow);
      out += `\x1b[38;2;${mix(0)};${mix(1)};${mix(2)}m${letters[i]}`;
    } else {
      out += distance <= 1 ? `\x1b[1m${letters[i]}\x1b[22m` : `\x1b[2m${letters[i]}\x1b[22m`;
    }
  }
  return fullColour ? `${out}\x1b[39m` : out;
}

/** How far an arrival that started at `born` has come, from 0 to 1 over `ms`. Always 1 when motion is off. */
export function arrived(born: number, ms: number, now: number = Date.now()): number {
  if (!on) return 1;
  return Math.max(0, Math.min(1, (now - born) / ms));
}

const rgb = (c: readonly [number, number, number]) => `\x1b[38;2;${c[0]};${c[1]};${c[2]}m`;
const blend = (from: readonly [number, number, number], to: readonly [number, number, number], t: number) => [0, 1, 2].map((i) => Math.round(from[i]! + (to[i]! - from[i]!) * t)) as unknown as [number, number, number];
type Tone = readonly [number, number, number];
const DEFAULT_TONES = { work: [122, 162, 247] as Tone, ok: [158, 206, 106] as Tone, bad: [247, 118, 142] as Tone };
let REST: Tone = [88, 91, 112];
/** The band of light on the working line: what the letters rest at and what they brighten to. */
let SHINE: { from: Tone; to: Tone } = { from: [130, 140, 170], to: [235, 240, 255] };
export let TONES: { work: Tone; ok: Tone; bad: Tone } = DEFAULT_TONES;

/** Gives the moving lights a theme's colours, or the usual ones back when given nothing. */
export function setTones(tones: { rest: Tone; work: Tone; ok: Tone; bad: Tone } | undefined): void {
  REST = tones ? (tones.rest.map((v) => Math.round(v * 0.75)) as unknown as Tone) : [88, 91, 112];
  SHINE = tones ? { from: tones.rest, to: tones.work } : { from: [130, 140, 170], to: [235, 240, 255] };
  TONES = tones ? { work: tones.work, ok: tones.ok, bad: tones.bad } : DEFAULT_TONES;
}

/**
 * A light that travels along a line, such as the edge of the typing box, with a tail behind it. It says "the agent
 * is working" without taking a row. Without full colour the light is a short bright run on a dim line.
 */
export function comet(line: string, tone: keyof typeof TONES = "work", now: number = Date.now()): string {
  const cells = [...line];
  if (!on || cells.length < 8) return `\x1b[2m${line}\x1b[22m`;
  const lap = cells.length + 24;
  const head = Math.floor(now / 28) % lap;
  // A colour code is written only where the colour changes, so a still stretch of the line costs nothing to send.
  let out = "";
  let last = "";
  for (let i = 0; i < cells.length; i++) {
    const behind = head - i;
    const glow = behind >= 0 && behind < 22 ? 1 - behind / 22 : 0;
    const code = fullColour ? rgb(blend(REST, TONES[tone], glow * glow)) : glow > 0.6 ? "\x1b[22;1;36m" : "\x1b[22;39;2m";
    if (code !== last) out += code;
    last = code;
    out += cells[i];
  }
  return `${out}\x1b[22;39m`;
}

/** A whole line lit in `tone` that fades back to rest over `ms`: the moment a task ends, well or badly. */
export function fade(line: string, tone: keyof typeof TONES, born: number, ms: number, now: number = Date.now()): string {
  const left = 1 - arrived(born, ms, now);
  if (!on || left <= 0) return `\x1b[2m${line}\x1b[22m`;
  if (fullColour) return `${rgb(blend(REST, TONES[tone], left))}${line}\x1b[39m`;
  return `\x1b[${tone === "bad" ? 31 : tone === "ok" ? 32 : 36}m${line}\x1b[39m`;
}

/** The block that follows text while it is still being written. Nothing when motion is off. */
export const caret = (now: number = Date.now()): string => (on ? (Math.floor(now / 400) % 2 ? " ▍" : " ▏") : "");

/** A mark for terminals that can draw it, and its stand-in for the classic Windows console, whose font lacks many. */
export const glyph = (fancy: string, plain: string): string => (plainGlyphs ? plain : fancy);
