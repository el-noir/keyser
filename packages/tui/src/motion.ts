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
      const mix = (from: number, to: number) => Math.round(from + (to - from) * glow);
      out += `\x1b[38;2;${mix(130, 235)};${mix(140, 240)};${mix(170, 255)}m${letters[i]}`;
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
