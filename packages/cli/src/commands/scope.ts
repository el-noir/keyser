// The security engagement commands: `scope` says what may be tested, `findings` lists what was found, `report`
// writes it up, and `evidence` checks the log of everything that was sent.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import { findBrowser } from "@agent-harness/browser/cdp.ts";
import { verifyEvidence } from "@agent-harness/security/evidence.ts";
import { loadFindings, SEVERITIES } from "@agent-harness/security/findings.ts";
import { reportHtml, reportMarkdown, reportSarif, type ReportInput } from "@agent-harness/security/report.ts";
import { clearScope, DEFAULT_RATE, describeScope, loadScope, parseTarget, saveScope, scopeFile, targetText, type Scope } from "@agent-harness/security/scope.ts";
import { sessionsDir } from "../session/store.ts";
import { UsageError } from "../io/usage.ts";

/** Where one project's engagement is kept: its scope, its findings and its evidence log. */
export function engagementFiles(cwd: string, home = homeDir()) {
  const dir = join(home, "engagements", basename(sessionsDir(cwd)));
  return { dir, scope: scopeFile(home, basename(sessionsDir(cwd))), findings: join(dir, "findings.json"), evidence: join(dir, "evidence.jsonl") };
}

const HOW = `Set one up with:
  keyser scope set --name "Acme web test" --target app.acme.test --target 10.0.0.0/24 --authorized-by "Jane Doe, CTO of Acme, signed 12 May"
Optional: --from and --until (dates or times), --rule "no testing of /payments" (repeatable), --rate 20 (requests a second),
--callback 10.0.0.5 (the address the targets can reach this machine at, to prove flaws that only show when the target calls back).`;

const when = (text: string | undefined, flag: string) => {
  if (!text) return undefined;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw new UsageError(`${flag} "${text}" is not a date. Write it like 2027-01-31 or 2027-01-31T18:00.`);
  return date.toISOString();
};

export async function scope(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { name: { type: "string" }, target: { type: "string", multiple: true }, "authorized-by": { type: "string" }, from: { type: "string" }, until: { type: "string" }, rule: { type: "string", multiple: true }, rate: { type: "string" }, callback: { type: "string" }, cwd: { type: "string" } },
  });
  const files = engagementFiles(resolve(values.cwd ?? process.cwd()));
  const current = loadScope(files.scope);
  const [action = "show", ...rest] = positionals;
  const say = (text: string) => process.stdout.write(text + "\n");
  const targets = () => {
    try {
      return [...(values.target ?? []), ...rest].map(parseTarget);
    } catch (e) {
      throw new UsageError(e instanceof Error ? e.message : String(e));
    }
  };

  if (action === "show") {
    if (!current) {
      say(`No security engagement is set for this folder, so sessions here run as usual.\n\n${HOW}`);
      return 0;
    }
    say(describeScope(current).join("\n"));
    say(current.active ? "\nSessions in this folder are held to these targets. Switch it off with: keyser scope off" : "\nSwitched off: sessions here run as usual. Switch it back on with: keyser scope on");
    return 0;
  }
  if (action === "set") {
    const list = targets();
    if (!list.length) throw new UsageError(`Name at least one target with --target.\n\n${HOW}`);
    // Stating who gave permission is the one thing the tool cannot check and must not skip.
    if (!values["authorized-by"]?.trim()) throw new UsageError(`Say who gave permission to test these systems, with --authorized-by. Testing systems without their owner's permission is illegal in most places.\n\n${HOW}`);
    const rate = values.rate === undefined ? DEFAULT_RATE : Number(values.rate);
    if (!Number.isFinite(rate) || rate < 1 || rate > 1000) throw new UsageError("--rate must be between 1 and 1000 requests a second.");
    const from = when(values.from, "--from");
    const until = when(values.until, "--until");
    if (from && until && from >= until) throw new UsageError("--until must be later than --from.");
    const callback = values.callback?.trim();
    if (callback !== undefined && !/^(\[[^\]]+\]|[^:\s/]+)(:\d{1,5})?$/.test(callback)) throw new UsageError("--callback takes the address the targets can reach this machine at, such as 10.0.0.5 or 10.0.0.5:8089. No http:// and no path.");
    const next: Scope = { ...(callback ? { callback } : {}), name: values.name?.trim() || `Test of ${targetText(list[0]!)}`, targets: list, authorizedBy: values["authorized-by"].trim(), ...(from ? { from } : {}), ...(until ? { until } : {}), rules: (values.rule ?? []).map((r) => r.trim()).filter(Boolean), ratePerSecond: rate, active: true, created: new Date().toISOString() };
    saveScope(files.scope, next);
    say(`${describeScope(next).join("\n")}\n\nSaved. Sessions in this folder are now held to these targets, and what they send is logged in ${files.evidence}`);
    return 0;
  }
  if (!current) throw new UsageError(`No security engagement is set for this folder.\n\n${HOW}`);
  if (action === "add") {
    const list = targets();
    if (!list.length) throw new UsageError("Name the targets to add: keyser scope add <host> [<host> ...]");
    const known = new Set(current.targets.map(targetText));
    saveScope(files.scope, { ...current, targets: [...current.targets, ...list.filter((t) => !known.has(targetText(t)))] });
    say(`Targets are now: ${[...known, ...list.map(targetText).filter((t) => !known.has(t))].join(", ")}`);
    return 0;
  }
  if (action === "on" || action === "off") {
    saveScope(files.scope, { ...current, active: action === "on" });
    say(action === "on" ? `"${current.name}" is on: sessions here are held to its targets.` : `"${current.name}" is off: sessions here run as usual. Its findings and evidence are kept.`);
    return 0;
  }
  if (action === "clear") {
    clearScope(files.scope);
    say(`Removed the engagement "${current.name}" from this folder. Its findings and evidence stay in ${files.dir}`);
    return 0;
  }
  throw new UsageError(`There is no "scope ${action}". Use: keyser scope, then set, add, on, off or clear.`);
}

export async function findings(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { json: { type: "boolean", default: false }, cwd: { type: "string" } } });
  const all = loadFindings(engagementFiles(resolve(values.cwd ?? process.cwd())).findings);
  if (values.json) {
    process.stdout.write(JSON.stringify(all, null, 2) + "\n");
    return 0;
  }
  process.stdout.write(findingLines(all).join("\n") + "\n");
  return 0;
}

/** The findings as a short list, confirmed ones first and worst first. */
export function findingLines(all: ReturnType<typeof loadFindings>): string[] {
  if (!all.length) return ["No findings are recorded for this folder yet."];
  const order = (f: (typeof all)[number]) => (f.status === "confirmed" ? 0 : 10) + SEVERITIES.indexOf(f.severity);
  const sorted = [...all].sort((a, b) => order(a) - order(b));
  const confirmed = all.filter((f) => f.status === "confirmed").length;
  return [
    `${confirmed} confirmed, ${all.length - confirmed} not confirmed.`,
    ...sorted.map((f) => `${f.status === "confirmed" ? "✓" : "?"} ${f.id.padEnd(5)} ${f.severity.padEnd(8)} ${f.title}  (${f.target})${f.status === "confirmed" ? "" : `\n        not confirmed: ${f.verdict}`}`),
  ];
}

const FORMATS = ["md", "html", "pdf", "sarif"];

export async function report(args: string[], version: string): Promise<number> {
  const { values } = parseArgs({ args, options: { format: { type: "string", short: "f" }, output: { type: "string", short: "o" }, cwd: { type: "string" } } });
  const cwd = resolve(values.cwd ?? process.cwd());
  const files = engagementFiles(cwd);
  const current = loadScope(files.scope);
  if (!current) throw new UsageError(`No security engagement is set for this folder, so there is nothing to report.\n\n${HOW}`);
  const format = values.format ?? (values.output?.split(".").pop() ?? "md");
  if (!FORMATS.includes(format)) throw new UsageError(`--format must be one of: ${FORMATS.join(", ")}.`);
  const input: ReportInput = { scope: current, findings: loadFindings(files.findings), evidence: verifyEvidence(files.evidence), evidenceFile: files.evidence, tool: `keyser ${version}`.trim() };
  const file = resolve(cwd, values.output ?? `security-report.${format}`);
  if (format === "pdf") {
    // The installed browser prints the page; nothing else on the machine is needed.
    const browser = findBrowser();
    if (!browser) throw new UsageError("A PDF needs Chrome, Edge or Chromium installed. Use --format html and print that, or --format md.");
    const dir = mkdtempSync(join(tmpdir(), "report-"));
    try {
      const page = join(dir, "report.html");
      writeFileSync(page, reportHtml(input));
      const r = spawnSync(browser, ["--headless=new", "--disable-gpu", "--no-pdf-header-footer", `--user-data-dir=${join(dir, "profile")}`, ...(process.platform === "linux" && (process.getuid?.() === 0 || process.env.CI) ? ["--no-sandbox"] : []), `--print-to-pdf=${file}`, `file://${page}`], { stdio: "ignore", timeout: 60_000, windowsHide: true });
      if (r.status !== 0) throw new Error("The browser could not print the report. Use --format html and print it from there.");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } else {
    writeFileSync(file, format === "md" ? reportMarkdown(input) : format === "html" ? reportHtml(input) : reportSarif(input));
  }
  process.stdout.write(`${file}\n`);
  const confirmed = input.findings.filter((f) => f.status === "confirmed").length;
  process.stderr.write(`${confirmed} confirmed finding${confirmed === 1 ? "" : "s"}, ${input.findings.length - confirmed} unconfirmed lead${input.findings.length - confirmed === 1 ? "" : "s"}. Evidence log: ${input.evidence.ok ? "intact" : `BROKEN at entry ${input.evidence.brokenAt}`}.\n`);
  return 0;
}

export async function evidence(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, allowPositionals: true, options: { cwd: { type: "string" } } });
  const files = engagementFiles(resolve(values.cwd ?? process.cwd()));
  const check = verifyEvidence(files.evidence);
  const count = (kind: string) => check.entries.filter((e) => e.kind === kind).length;
  process.stdout.write(`${files.evidence}\n${check.entries.length} entries: ${count("request")} requests let through, ${count("blocked")} refused, ${count("action")} agent actions, ${count("finding")} findings.\n`);
  if (!check.ok) {
    process.stdout.write(`BROKEN at entry ${check.brokenAt}: that line does not follow from the one before it. The log was changed after it was written, or is damaged.\n`);
    return 1;
  }
  process.stdout.write(check.entries.length ? `Intact: every entry follows from the one before it.\nLast hash: ${check.head}\n` : "Nothing has been logged yet.\n");
  return 0;
}
