// `keyser receipt` and `keyser replay`: the proof of the last task in this folder, and a page that plays the session back.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildReceipt, readTrace, receiptMarkdown, receiptText, type Receipt } from "../proof/receipt.ts";
import { replayHtml, tracesFor } from "../proof/replay.ts";
import { UsageError } from "../io/usage.ts";
import { loadSettings } from "../config/settings.ts";

/** Writes the replay page for one trace and returns where it went. */
export function writeReplay(traceDir: string, file: string): string {
  const events = readTrace(traceDir);
  if (!events.some((e) => e.type === "user")) throw new Error("Nothing has happened in this session yet.");
  const saved = join(traceDir, "receipt.json");
  const receipt = existsSync(saved) ? (JSON.parse(readFileSync(saved, "utf8")) as Receipt) : buildReceipt(events);
  writeFileSync(file, replayHtml(events, receipt && { text: receiptText(receipt), result: receipt.result }));
  return file;
}

const NONE = "No session has been recorded for this folder yet. Run a task here first.";

export async function receipt(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { md: { type: "boolean", default: false }, "no-badge": { type: "boolean", default: false }, json: { type: "boolean", default: false }, words: { type: "string" }, cwd: { type: "string" } } });
  if (values.words !== undefined && values.words !== "plain" && values.words !== "technical") throw new UsageError("--words must be plain or technical.");
  const cwd = resolve(values.cwd ?? process.cwd());
  const plain = (values.words ?? loadSettings(cwd).values.words) === "plain";
  const traces = tracesFor(cwd);
  if (!traces.length) throw new UsageError(NONE);
  // The saved receipt knows what commands changed as well; an older trace is read afresh.
  for (const dir of traces) {
    const saved = join(dir, "receipt.json");
    const found = existsSync(saved) ? (JSON.parse(readFileSync(saved, "utf8")) as Receipt) : buildReceipt(readTrace(dir));
    if (!found) continue;
    process.stdout.write(values.json ? JSON.stringify(found, null, 2) + "\n" : values.md ? receiptMarkdown(found, !values["no-badge"]) : receiptText(found, plain) + "\n");
    // A script can tell proved work from unproved by the exit code.
    return found.result === "unverified" ? 1 : 0;
  }
  process.stderr.write("No task here has changed any files yet, so there is no receipt.\n");
  return 1;
}

export async function replay(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { output: { type: "string", short: "o" }, cwd: { type: "string" } } });
  const cwd = resolve(values.cwd ?? process.cwd());
  const traceDir = positionals[0] ? resolve(positionals[0]) : tracesFor(cwd)[0];
  if (!traceDir) throw new UsageError(NONE);
  if (!existsSync(join(traceDir, "events.jsonl"))) throw new UsageError(`${traceDir} holds no recorded session.`);
  const file = writeReplay(traceDir, resolve(cwd, values.output ?? "replay.html"));
  process.stdout.write(`${file}\n`);
  process.stderr.write("Open it in any browser. Things that looked like keys or passwords were hidden; read it through before you share it.\n");
  return 0;
}
