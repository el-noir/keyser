// The replay file: one web page, with nothing to install, that plays a whole session back step by step. It is built
// from the trace the session already wrote. Send it to a colleague, or attach it to a pull request.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import { badgeHtml } from "./badge.ts";
import { readTrace, type Receipt, type TraceEvent } from "./receipt.ts";

/** Things that look like credentials, blanked before the page is written. Best effort: read the page before sharing it. */
const SECRETS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{20,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
  /(\b[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Z0-9_]*\s*[=:]\s*["']?)[^\s"']{8,}/g,
];

export function redact(text: string): string {
  let out = text;
  for (const pattern of SECRETS) out = out.replace(pattern, (_m, lead) => `${typeof lead === "string" ? lead : ""}[hidden]`);
  return out;
}

/** This folder's trace directories, newest first. */
export function tracesFor(cwd: string, home = homeDir()): string[] {
  const root = join(home, "traces");
  if (!existsSync(root)) return [];
  return readdirSync(root).sort().reverse().map((name) => join(root, name)).filter((dir) => {
    try {
      const first = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n", 1)[0] ?? "";
      return (JSON.parse(first) as TraceEvent).cwd === cwd;
    } catch {
      return false;
    }
  });
}

export interface ReplayStep {
  /** Milliseconds since the session began. */
  at: number;
  kind: "user" | "agent" | "tool" | "check" | "note" | "end";
  title: string;
  body?: string;
  /** For a tool: what it returned, and whether it failed. */
  output?: string;
  failed?: boolean;
  tokens?: number;
}

const CAP = 6000;
const cut = (text: string) => (text.length > CAP ? `${text.slice(0, CAP * 0.7)}\n… ${text.length - CAP} characters left out …\n${text.slice(-CAP * 0.3)}` : text);

function callTitle(name: string, input: Record<string, unknown>): { title: string; body?: string } {
  if (name === "bash") return { title: "Run", body: String(input.command ?? "") };
  if (name === "write") return { title: `Write ${input.path}`, body: String(input.content ?? "") };
  if (name === "edit") return { title: `Edit ${input.path}`, body: `- ${String(input.old ?? "").split("\n").join("\n- ")}\n+ ${String(input.new ?? "").split("\n").join("\n+ ")}` };
  if (name === "read") return { title: `Read ${input.path}` };
  return { title: name, body: JSON.stringify(input, null, 2) };
}

/** The trace as the steps a person would recognise. */
export function replaySteps(events: TraceEvent[]): ReplayStep[] {
  const t0 = events[0] ? Date.parse(events[0].t) : 0;
  const results = new Map<string, TraceEvent>();
  for (const e of events) if (e.type === "tool") results.set(String(e.id), e);
  const steps: ReplayStep[] = [];
  for (const e of events) {
    const at = Date.parse(e.t) - t0;
    if (e.type === "user") {
      const text = String(e.text);
      if (e.gate) steps.push({ at, kind: "check", title: "Sent back to finish the work", body: cut(text) });
      else if (e.steering && text.startsWith("The user ")) steps.push({ at, kind: "note", title: text.split("\n")[0]!.replace(/^The user /, "You ").replace(/\. These files.*$/, "") });
      else steps.push({ at, kind: "user", title: e.steering ? "You (while it worked)" : "You", body: cut(typeof e.typed === "string" ? e.typed : (text.split("\n\n").pop() ?? "")) });
    } else if (e.type === "model") {
      const usage = e.usage as { input?: number; output?: number } | undefined;
      const tokens = (usage?.input ?? 0) + (usage?.output ?? 0);
      if (String(e.text ?? "").trim()) steps.push({ at, kind: "agent", title: "Agent", body: cut(String(e.text)), tokens });
      for (const call of (e.tool_calls as { id: string; name: string; input: Record<string, unknown> }[] | undefined) ?? []) {
        const result = results.get(call.id);
        const shown = callTitle(call.name, call.input);
        steps.push({ at, kind: "tool", title: shown.title, ...(shown.body ? { body: cut(shown.body) } : {}), output: cut(String(result?.output ?? "(no result: the run stopped first)")), failed: Boolean(result?.is_error) });
      }
    } else if (e.type === "baseline") {
      steps.push({ at, kind: "check", title: `Check before any work: ${e.exitCode === 0 ? "passed" : "failed"}`, body: String(e.command), output: cut(String(e.tail ?? "")), failed: e.exitCode !== 0 });
    } else if (e.type === "gate") {
      const ran = e.ran as { command: string; tail: string } | undefined;
      steps.push({ at, kind: "check", title: e.pass ? "Proof check passed" : `Proof check: not done (${String(e.reason ?? "").replaceAll("_", " ")})`, ...(ran ? { body: ran.command, output: cut(ran.tail) } : {}), failed: !e.pass });
    } else if (e.type === "undo" || e.type === "rewind" || e.type === "compact") {
      steps.push({ at, kind: "note", title: e.type === "undo" ? "You undid the last step" : e.type === "rewind" ? "You went back to an earlier message" : "The earlier conversation was summarised to make room" });
    } else if (e.type === "retry") {
      const wait = Math.round(Number(e.wait_ms ?? 0) / 1000);
      const why = e.trouble === "empty" ? "The model answered with nothing" : "No whole answer came";
      steps.push({ at, kind: "note", title: `${why}. Asked again${wait ? ` after ${wait} s` : ""}`, ...(e.error ? { body: cut(String(e.error)) } : {}) });
    } else if (e.type === "end") {
      const cost = typeof e.cost_usd === "number" ? ` · $${e.cost_usd.toFixed(4)} so far` : "";
      steps.push({ at, kind: "end", title: `${e.status === "done" ? (e.unverified ? "Finished, not proved" : "Finished") : `Stopped: ${String(e.status).replace("_", " ")}`}${cost}`, failed: e.status !== "done" || Boolean(e.unverified), ...(e.error ? { body: String(e.error) } : {}) });
    }
  }
  return steps;
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>__TITLE__</title>
<style>
:root{--bg:#0f1115;--panel:#171a21;--line:#262b36;--text:#e6e8ee;--dim:#8b93a5;--accent:#7aa2f7;--ok:#7bd88f;--bad:#f7768e;--warn:#e0af68}
@media (prefers-color-scheme:light){:root{--bg:#f6f7f9;--panel:#fff;--line:#dfe3ea;--text:#1b1f27;--dim:#667085;--accent:#2f5fd0;--ok:#1a7f37;--bad:#c62f45;--warn:#9a6700}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
header{position:sticky;top:0;z-index:2;background:var(--bg);border-bottom:1px solid var(--line);padding:14px 20px}
h1{font-size:16px;margin:0 0 2px}.meta{color:var(--dim);font-size:13px}
.bar{display:flex;gap:10px;align-items:center;margin-top:10px}
button{background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px 12px;font:inherit;cursor:pointer}
button:hover{border-color:var(--accent)}input[type=range]{flex:1;accent-color:var(--accent)}
#pos{color:var(--dim);font-size:13px;min-width:120px;text-align:right;font-variant-numeric:tabular-nums}
main{max-width:920px;margin:0 auto;padding:18px 20px 80px}
.receipt{border:1px solid var(--line);border-left:4px solid var(--ok);background:var(--panel);border-radius:10px;padding:12px 16px;margin-bottom:18px;white-space:pre-wrap;font:13px/1.5 ui-monospace,Menlo,Consolas,monospace}
.receipt.bad{border-left-color:var(--warn)}
#badge{margin:-8px 0 18px}
.step{border:1px solid var(--line);background:var(--panel);border-radius:10px;margin:10px 0;overflow:hidden}
.step.hidden{display:none}.step.now{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
.head{display:flex;gap:10px;align-items:baseline;padding:8px 14px;cursor:pointer}
.tag{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--dim);min-width:52px}
.user .tag{color:var(--accent)}.failed .title{color:var(--bad)}.check:not(.failed) .title,.end:not(.failed) .title{color:var(--ok)}
.title{font-weight:600;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.time{color:var(--dim);font-size:12px;font-variant-numeric:tabular-nums}
pre{margin:0;padding:10px 14px;border-top:1px solid var(--line);white-space:pre-wrap;word-break:break-word;font:13px/1.45 ui-monospace,Menlo,Consolas,monospace;max-height:420px;overflow:auto}
pre.out{color:var(--dim)}.user pre,.agent pre{font:inherit;max-height:none}
.closed pre{display:none}footer{color:var(--dim);font-size:12px;text-align:center;padding:20px}
</style></head><body>
<header><h1>__TITLE__</h1><div class="meta">__META__</div>
<div class="bar"><button id="play">▶ Play</button><button id="prev">←</button><button id="next">→</button><input id="scrub" type="range" min="0" value="0"><span id="pos"></span></div></header>
<main><div id="receipt"></div><div id="badge"></div><div id="steps"></div></main>
<footer>Keys: space plays, ← → step. Things that looked like passwords or keys were hidden; read it through before you share it.</footer>
<script>
const DATA=__DATA__;
const steps=DATA.steps,box=document.getElementById("steps"),scrub=document.getElementById("scrub"),pos=document.getElementById("pos");
const clock=ms=>{const s=Math.round(ms/1000);return Math.floor(s/60)+":"+String(s%60).padStart(2,"0")};
if(DATA.receipt){const r=document.getElementById("receipt");r.className="receipt"+(DATA.receiptOk?"":" bad");r.textContent=DATA.receipt}
if(DATA.badge){document.getElementById("badge").innerHTML=DATA.badge}
const els=steps.map((s,i)=>{const d=document.createElement("div");d.className="step "+s.kind+(s.failed?" failed":"")+(s.kind==="tool"?" closed":"");
const h=document.createElement("div");h.className="head";
for(const [c,t] of [["tag",s.kind==="tool"?"did":s.kind],["title",s.title+(s.kind==="tool"&&s.body?": "+s.body.split("\\n")[0].slice(0,120):"")],["time",clock(s.at)]]){const e=document.createElement("span");e.className=c;e.textContent=t;h.appendChild(e)}
h.onclick=()=>d.classList.toggle("closed");d.appendChild(h);
if(s.body){const p=document.createElement("pre");p.textContent=s.body;d.appendChild(p)}
if(s.output){const p=document.createElement("pre");p.className="out";p.textContent=s.output;d.appendChild(p)}
box.appendChild(d);return d});
let at=steps.length-1,timer;scrub.max=steps.length-1;
function show(n,scroll){at=Math.max(0,Math.min(steps.length-1,n));els.forEach((e,i)=>{e.classList.toggle("hidden",i>at);e.classList.toggle("now",i===at&&at<steps.length-1)});scrub.value=at;pos.textContent="step "+(at+1)+" of "+steps.length+" · "+clock(steps[at]?steps[at].at:0);if(scroll&&els[at])els[at].scrollIntoView({block:"center",behavior:"smooth"})}
function stop(){clearInterval(timer);timer=0;document.getElementById("play").textContent="▶ Play"}
function play(){if(timer)return stop();if(at>=steps.length-1)show(0,true);document.getElementById("play").textContent="❚❚ Pause";timer=setInterval(()=>{if(at>=steps.length-1)return stop();show(at+1,true)},900)}
document.getElementById("play").onclick=play;document.getElementById("prev").onclick=()=>{stop();show(at-1,true)};document.getElementById("next").onclick=()=>{stop();show(at+1,true)};
scrub.oninput=()=>{stop();show(Number(scrub.value),true)};
document.onkeydown=e=>{if(e.key===" "){e.preventDefault();play()}else if(e.key==="ArrowLeft"){stop();show(at-1,true)}else if(e.key==="ArrowRight"){stop();show(at+1,true)}};
show(at,false);
</script></body></html>
`;

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The whole page for one trace. `receipt` is the last run's receipt as text, shown at the top. */
export function replayHtml(events: TraceEvent[], receipt?: { text: string; result: Receipt["result"] }): string {
  const steps = replaySteps(events).map((s) => ({ ...s, title: redact(s.title), ...(s.body ? { body: redact(s.body) } : {}), ...(s.output ? { output: redact(s.output) } : {}) }));
  const session = events.find((e) => e.type === "session");
  const first = steps.find((s) => s.kind === "user")?.body?.split("\n")[0]?.slice(0, 80) ?? "Session";
  const end = events.findLast((e) => e.type === "end");
  const meta = [String(session?.model ?? ""), events[0]?.t.slice(0, 16).replace("T", " ") + " UTC", `${steps.length} steps`, typeof end?.cost_usd === "number" ? `$${end.cost_usd.toFixed(4)}` : ""].filter(Boolean).join(" · ");
  const data = JSON.stringify({ steps, ...(receipt ? { receipt: redact(receipt.text), receiptOk: receipt.result !== "unverified", badge: badgeHtml(receipt.result) } : {}) }).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, " ");
  return PAGE.replaceAll("__TITLE__", () => escapeHtml(`Session replay: ${redact(first)}`)).replace("__META__", () => escapeHtml(meta)).replace("__DATA__", () => data);
}

export { readTrace };
