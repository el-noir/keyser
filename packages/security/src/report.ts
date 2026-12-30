// The engagement report, written from what the harness recorded: the scope, the findings it confirmed by running
// their proofs, the leads it could not confirm, and the evidence log's own account of what was sent where.
import type { EvidenceCheck } from "./evidence.ts";
import { SEVERITIES, type Finding } from "./findings.ts";
import { STANDING_RULES, targetText, type Scope } from "./scope.ts";

export interface ReportInput {
  scope: Scope;
  findings: Finding[];
  evidence: EvidenceCheck;
  evidenceFile: string;
  /** The program that wrote the report, with its version. */
  tool: string;
  now?: Date;
}

const bySeverity = (findings: Finding[]) => [...findings].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
const cap = (word: string) => word[0]!.toUpperCase() + word.slice(1);

function evidenceSummary(e: EvidenceCheck) {
  const count = (kind: string) => e.entries.filter((x) => x.kind === kind).length;
  const hosts = [...new Set(e.entries.filter((x) => x.kind === "request").map((x) => `${x.host}:${x.port}`))];
  return { requests: count("request"), blocked: count("blocked"), actions: count("action"), hosts, first: e.entries[0]?.t, last: e.entries.at(-1)?.t };
}

export function reportMarkdown(input: ReportInput): string {
  const { scope, evidence } = input;
  const confirmed = bySeverity(input.findings.filter((f) => f.status === "confirmed"));
  const leads = bySeverity(input.findings.filter((f) => f.status !== "confirmed"));
  const ev = evidenceSummary(evidence);
  const unlocked = evidence.entries.some((e) => e.kind === "start" && e.locked === false);
  const fence = (text: string) => ["```", text.replaceAll("```", "'''").trimEnd() || "(no output)", "```"];
  const out: string[] = [
    `# Security test report: ${scope.name}`,
    "",
    `Written ${(input.now ?? new Date()).toISOString().slice(0, 16).replace("T", " ")} UTC by ${input.tool}.`,
    "",
    "## Summary",
    "",
    confirmed.length
      ? `${confirmed.length} finding${confirmed.length === 1 ? " was" : "s were"} confirmed: ${SEVERITIES.map((s) => [s, confirmed.filter((f) => f.severity === s).length] as const).filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(", ")}.`
      : "No finding was confirmed.",
    leads.length ? `${leads.length} lead${leads.length === 1 ? "" : "s"} could not be confirmed and ${leads.length === 1 ? "is" : "are"} listed separately. A lead is not a finding.` : "",
    "",
    "Every confirmed finding below was checked by the test harness itself, not taken on the AI model's word: it ran the proof command twice and a control command once, and the effect appeared with the payload and not without it.",
    "",
    ...(confirmed.length ? ["| ID | Severity | Finding | Target |", "| --- | --- | --- | --- |", ...confirmed.map((f) => `| ${f.id} | ${cap(f.severity)} | ${f.title.replaceAll("|", "\\|")} | ${f.target} |`), ""] : []),
    "## Scope and permission",
    "",
    `- **Targets:** ${scope.targets.map(targetText).join(", ")}`,
    `- **Permission given by:** ${scope.authorizedBy}`,
    `- **Window:** ${scope.from || scope.until ? `${scope.from ?? "no start set"} to ${scope.until ?? "no end set"}` : "no dates set"}`,
    `- **Rate limit:** ${scope.ratePerSecond} requests a second`,
    "- **Rules of engagement:**",
    ...[...STANDING_RULES, ...scope.rules].map((r) => `  - ${r}`),
    "",
    "## Findings",
    "",
    ...(confirmed.length ? [] : ["None confirmed.", ""]),
    ...confirmed.flatMap((f) => [
      `### ${f.id}: ${f.title}`,
      "",
      `**Severity:** ${cap(f.severity)} · **Target:** ${f.target} · **Confirmed:** ${f.time.slice(0, 16).replace("T", " ")} UTC`,
      "",
      f.summary,
      "",
      `**Impact.** ${f.impact}`,
      "",
      `**Fix.** ${f.fix}`,
      "",
      "**Reproduce.** Run:",
      "",
      ...fence(f.proof.command),
      "",
      `The output matches \`${f.proof.expect.replaceAll("`", "'")}\`. The harness saw:`,
      "",
      ...fence(f.observed.proof),
      "",
      "**Control.** The same request without the payload does not show it:",
      "",
      ...fence(f.proof.control),
      "",
      ...fence(f.observed.control),
      "",
    ]),
    ...(leads.length ? ["## Leads that were not confirmed", "", "These were suspected but the proof did not hold when the harness ran it. They need a person to look before they are treated as real.", "", ...leads.flatMap((f) => [`- **${f.id}: ${f.title}** (${f.severity}, ${f.target}). Not confirmed: ${f.verdict}.`]), ""] : []),
    "## Evidence",
    "",
    `- ${ev.requests} request${ev.requests === 1 ? "" : "s"} were let through to in-scope targets${ev.hosts.length ? ` (${ev.hosts.join(", ")})` : ""}.`,
    `- ${ev.blocked} request${ev.blocked === 1 ? "" : "s"} to anything else ${ev.blocked === 1 ? "was" : "were"} refused by the scope lock.`,
    `- ${ev.actions} tool action${ev.actions === 1 ? "" : "s"} by the agent ${ev.actions === 1 ? "was" : "were"} recorded.`,
    ...(ev.first ? [`- First entry ${ev.first}, last entry ${ev.last}.`] : []),
    `- Log: \`${input.evidenceFile}\`, ${evidence.entries.length} entries. Each entry carries the hash of the one before it.`,
    evidence.ok ? `- The chain checks out. Last hash: \`${evidence.head}\`` : `- **The chain is broken at entry ${evidence.brokenAt}.** The log was changed after it was written, or is damaged. Do not rely on entries from there on.`,
    "",
    "## How AI was used",
    "",
    unlocked
      ? "An AI model chose and ran the test steps through a harness. **In at least one session the scope lock was not in force for commands**, because the system had no command sandbox: commands were pointed at the scope proxy but could have gone around it, so the log may not show everything that was sent. The browser was held to the targets. It could also search the web and read public pages to look things up; each lookup is in the log as an action. The model's own claims were not used as evidence."
      : "An AI model chose and ran the test steps through a harness that confined it. Commands and the browser could reach only the targets above; everything else was refused at the network level and logged. It could also search the web and read public pages to look things up; each lookup is in the log as an action. The model's own claims were not used as evidence.",
    "",
  ];
  return out.filter((line, i, all) => !(line === "" && all[i - 1] === "")).join("\n");
}

const esc = (text: string) => text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
const inline = (text: string) => esc(text).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");

/** The same report as a page that prints well. Only the Markdown this file itself writes is understood. */
export function reportHtml(input: ReportInput): string {
  const body: string[] = [];
  let list = 0;
  let code: string[] | undefined;
  let table = false;
  const close = (to = 0) => { while (list > to) { body.push("</ul>"); list--; } };
  for (const line of reportMarkdown(input).split("\n")) {
    if (line === "```") {
      if (code) { body.push(`<pre>${esc(code.join("\n"))}</pre>`); code = undefined; } else { close(); code = []; }
      continue;
    }
    if (code) { code.push(line); continue; }
    if (line.startsWith("|")) {
      const cells = line.slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim().replaceAll("\\|", "|"));
      if (cells.every((c) => /^-+$/.test(c))) continue;
      body.push(`${table ? "" : "<table>"}<tr>${cells.map((c) => (table ? `<td>${inline(c)}</td>` : `<th>${inline(c)}</th>`)).join("")}</tr>`);
      table = true;
      continue;
    }
    if (table) { body.push("</table>"); table = false; }
    const item = /^(\s*)- (.*)$/.exec(line);
    if (item) {
      const depth = item[1]!.length / 2 + 1;
      while (list < depth) { body.push("<ul>"); list++; }
      close(depth);
      body.push(`<li>${inline(item[2]!)}</li>`);
      continue;
    }
    close();
    const heading = /^(#{1,3}) (.*)$/.exec(line);
    if (heading) body.push(`<h${heading[1]!.length}>${inline(heading[2]!)}</h${heading[1]!.length}>`);
    else if (line) body.push(`<p>${inline(line)}</p>`);
  }
  close();
  if (table) body.push("</table>");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(`Security test report: ${input.scope.name}`)}</title><style>
body{font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1b1f27;max-width:820px;margin:40px auto;padding:0 24px}
h1{font-size:26px;border-bottom:2px solid #1b1f27;padding-bottom:8px}h2{font-size:19px;margin-top:32px;border-bottom:1px solid #d5d9e0;padding-bottom:4px}h3{font-size:16px;margin-top:26px}
pre{background:#f4f5f7;border:1px solid #dfe3ea;border-radius:6px;padding:10px 12px;font:12.5px/1.45 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-word}
code{font:13px ui-monospace,Menlo,Consolas,monospace;background:#f4f5f7;padding:1px 4px;border-radius:4px;word-break:break-all}
table{border-collapse:collapse;width:100%;margin:12px 0}th,td{border:1px solid #d5d9e0;padding:6px 10px;text-align:left}th{background:#f4f5f7}
@media print{body{margin:0;max-width:none}h3{break-after:avoid}pre{break-inside:avoid}}
</style></head><body>
${body.join("\n")}
</body></html>
`;
}

const SARIF_LEVEL: Record<string, string> = { critical: "error", high: "error", medium: "warning", low: "note", info: "note" };
const SCORE: Record<string, string> = { critical: "9.5", high: "8.0", medium: "5.5", low: "3.0", info: "0.0" };

/** Confirmed findings in the SARIF format that code-scanning tools read. Leads are left out. */
export function reportSarif(input: ReportInput): string {
  const confirmed = bySeverity(input.findings.filter((f) => f.status === "confirmed"));
  const [name = input.tool, version = ""] = input.tool.split(" ");
  return JSON.stringify({
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [{
      tool: { driver: { name, ...(version ? { version } : {}), rules: confirmed.map((f) => ({ id: f.id, name: f.title, shortDescription: { text: f.title }, fullDescription: { text: f.summary }, help: { text: `Fix: ${f.fix}` }, properties: { "security-severity": SCORE[f.severity] } })) } },
      results: confirmed.map((f) => ({
        ruleId: f.id,
        level: SARIF_LEVEL[f.severity],
        message: { text: `${f.summary}\n\nImpact: ${f.impact}\n\nReproduce: ${f.proof.command}` },
        locations: [{ physicalLocation: { artifactLocation: { uri: /^[a-z][a-z0-9+.-]*:\/\//i.test(f.target) ? f.target : `https://${f.target}` } } }],
        properties: { severity: f.severity, confirmedAt: f.time, verdict: f.verdict },
      })),
    }],
  }, null, 2) + "\n";
}
