// Small things said the same way everywhere.

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "48 seconds", "1 minute 6 seconds", "2 hours 3 minutes". */
export function duration(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return count(s, "second");
  if (s < 3600) return [count(Math.floor(s / 60), "minute"), ...(s % 60 ? [count(s % 60, "second")] : [])].join(" ");
  const minutes = Math.round((s % 3600) / 60);
  return [count(Math.floor(s / 3600), "hour"), ...(minutes ? [count(minutes, "minute")] : [])].join(" ");
}

/** The time for today, and the day as well for anything older. */
export function when(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return time;
  return `${date.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) })}, ${time}`;
}

/** Dollars, with enough digits to say something about a small amount. */
export const money = (usd: number) => (usd > 0 && usd < 0.01 ? "under $0.01" : `$${usd.toFixed(2)}`);

export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const modelName = (model: string) => model.slice(model.indexOf("/") + 1);
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Colour and cursor codes that programs print for a terminal. */
const CODES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
/** What a program printed, as words alone. */
export const printed = (output: string) => output.replace(CODES, "").replace(/\r\n?/g, "\n").trim();
