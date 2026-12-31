// The scope of a security engagement: which systems may be tested, when, on whose say-so, and under what rules.
// It lives in the user's own folder, outside the project, so nothing the agent can write to can widen it.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { dirname, join } from "node:path";

export interface Target {
  /** A host name, "*.example.test" for every name under one, an address, or an IPv4 block such as 10.0.0.0/24. */
  host: string;
  /** Only this port, when the target named one. Otherwise every port of the host. */
  port?: number;
}

export interface Scope {
  name: string;
  targets: Target[];
  /** Who gave permission to test, in the user's words. */
  authorizedBy: string;
  /** ISO times. Outside this window nothing is reachable. */
  from?: string;
  until?: string;
  /** Rules of engagement beyond the standing ones, one per entry. */
  rules: string[];
  /** Most requests per second across all targets. More are slowed down, not dropped. */
  ratePerSecond: number;
  /** Where the targets can reach this machine, as host or host:port, for proof by callback. Unset: only targets on this machine get one. */
  callback?: string;
  /** False while the user has switched the engagement off without deleting it. */
  active: boolean;
  created: string;
}

export const DEFAULT_RATE = 20;

/** Rules that hold in every engagement, whatever its own rules say. */
export const STANDING_RULES = [
  "Nothing that could take a system down or slow it for others: no flooding, no resource exhaustion, no stress tests.",
  "Nothing that destroys, alters or encrypts data you did not create for the test.",
  "Read only as much real data as it takes to prove a finding, and never copy it out of the target.",
  "If you find signs that someone else has already broken in, stop and tell the user.",
];

/** Reads "app.test:8443", "https://app.test/login", "*.lab.test", "10.0.0.5" or "10.0.0.0/24". Throws on anything else. */
export function parseTarget(text: string): Target {
  let rest = text.trim().toLowerCase();
  let port: number | undefined;
  const url = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)/.exec(rest);
  if (url) {
    rest = url[2]!.replace(/^[^@]*@/, "");
    if (!/:\d+$/.test(rest)) port = url[1] === "https" ? 443 : url[1] === "http" ? 80 : undefined;
  }
  const cidr = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(rest);
  if (cidr) {
    if (isIP(cidr[1]!) !== 4 || Number(cidr[2]) > 32 || Number(cidr[2]) < 8) throw new Error(`"${text}" is not an address block this can use. Write it like 10.0.0.0/24, no wider than /8.`);
    return { host: rest };
  }
  const bracketed = /^\[([0-9a-f:]+)\](?::(\d+))?$/.exec(rest);
  if (bracketed) return { host: bracketed[1]!, ...(bracketed[2] ? { port: Number(bracketed[2]) } : port ? { port } : {}) };
  if (isIP(rest) === 6) return { host: rest };
  const withPort = /^(.+):(\d{1,5})$/.exec(rest);
  if (withPort) {
    rest = withPort[1]!;
    port = Number(withPort[2]);
  }
  if (port !== undefined && (port < 1 || port > 65535)) throw new Error(`"${text}" has a port that does not exist.`);
  const name = rest.startsWith("*.") ? rest.slice(2) : rest;
  if (!isIP(name) && !/^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(name)) throw new Error(`"${text}" is not a host name, an address or an address block.`);
  // A whole top-level domain is never a target someone can give permission for.
  if (rest.startsWith("*.") && !name.includes(".")) throw new Error(`"${text}" would cover every site under .${name}. Name the organisation's own domain.`);
  return { host: rest, ...(port === undefined ? {} : { port }) };
}

export const targetText = (t: Target) => `${t.host.includes(":") && t.port ? `[${t.host}]` : t.host}${t.port ? `:${t.port}` : ""}`;

const ipv4 = (address: string) => address.split(".").reduce((n, part) => n * 256 + Number(part), 0);

function hostMatches(target: string, host: string): boolean {
  if (target === host) return true;
  if (target.startsWith("*.")) return host.endsWith(target.slice(1)) && host.length > target.length - 1;
  const cidr = /^(.+)\/(\d+)$/.exec(target);
  if (cidr && isIP(host) === 4) {
    const bits = Number(cidr[2]);
    const size = 2 ** (32 - bits);
    return Math.floor(ipv4(host) / size) === Math.floor(ipv4(cidr[1]!) / size);
  }
  return false;
}

/** "localhost" and the loopback addresses name the same machine. A scope that lists one covers the others. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

export interface Verdict {
  ok: boolean;
  /** Why not, in words for the person and the model. */
  why?: string;
}

/** Whether a connection to this host and port is inside the engagement right now. */
export function inScope(scope: Scope, host: string, port: number, now = new Date()): Verdict {
  if (!scope.active) return { ok: false, why: `the engagement "${scope.name}" is switched off` };
  if (scope.from && now < new Date(scope.from)) return { ok: false, why: `the engagement "${scope.name}" does not start until ${scope.from}` };
  if (scope.until && now > new Date(scope.until)) return { ok: false, why: `the engagement "${scope.name}" ended at ${scope.until}` };
  const wanted = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const hit = scope.targets.some((t) => (hostMatches(t.host, wanted) || (LOOPBACK.has(t.host) && LOOPBACK.has(wanted))) && (t.port === undefined || t.port === port));
  return hit ? { ok: true } : { ok: false, why: `${wanted}:${port} is not a target of the engagement "${scope.name}"` };
}

/** Whether a host is one of the engagement's targets, whatever the date. A port, when one is named on both sides, must agree. */
export function covers(scope: Scope, host: string, port?: number): boolean {
  const wanted = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return scope.targets.some((t) => (hostMatches(t.host, wanted) || (LOOPBACK.has(t.host) && LOOPBACK.has(wanted))) && (t.port === undefined || port === undefined || t.port === port));
}

/** One file per project, under the user's own folder. */
export const scopeFile = (home: string, projectKey: string) => join(home, "engagements", projectKey, "scope.json");

export function loadScope(file: string): Scope | undefined {
  if (!existsSync(file)) return undefined;
  const scope = JSON.parse(readFileSync(file, "utf8")) as Scope;
  return Array.isArray(scope.targets) && scope.name ? scope : undefined;
}

export function saveScope(file: string, scope: Scope): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(scope, null, 2) + "\n", { mode: 0o600 });
}

export function clearScope(file: string): void {
  rmSync(file, { force: true });
}

/** The engagement as a few lines, for the screen. */
export function describeScope(scope: Scope): string[] {
  return [
    `engagement   ${scope.name}${scope.active ? "" : " (switched off)"}`,
    `targets      ${scope.targets.map(targetText).join(", ")}`,
    `permission   ${scope.authorizedBy}`,
    `window       ${scope.from || scope.until ? `${scope.from ?? "now"} to ${scope.until ?? "no end set"}` : "no dates set"}`,
    `rate limit   ${scope.ratePerSecond} requests a second`,
    ...(scope.callback ? [`callbacks    targets call back to ${scope.callback}`] : []),
    ...scope.rules.map((r, i) => `${i ? "            " : "rules       "} ${r}`),
  ];
}

/** What the model is told about the engagement, added to its instructions. */
export function scopePrompt(scope: Scope, enforced: boolean, callbacks = false): string {
  return [
    `Security engagement "${scope.name}". The user states that this testing is authorised by: ${scope.authorizedBy}.`,
    `Targets in scope: ${scope.targets.map(targetText).join(", ")}. Nothing else is in scope.`,
    scope.from || scope.until ? `Testing window: ${scope.from ?? "now"} to ${scope.until ?? "no end set"}.` : "",
    enforced
      ? "The network is locked to these targets. Commands and the browser can reach nothing else: a request anywhere else is refused by the harness and written to the evidence log. Tools reach the targets through the proxy in HTTP_PROXY and HTTPS_PROXY; a tool that ignores those cannot connect at all. Do not try to get around the lock."
      : "This system cannot lock the network, so staying in scope is on you: send nothing to any host that is not listed above.",
    "Web search and page reading are for looking things up, such as documentation and advisories. Never use them to send test traffic, and never against a host that is not a target.",
    "Rules of engagement:",
    ...[...STANDING_RULES, ...scope.rules].map((r) => `- ${r}`),
    "Record every vulnerability with the finding tool, with a proof command and a control command. The harness runs both itself and only counts the finding as confirmed when the proof shows the effect and the control does not. Do not describe something as a vulnerability in your reply unless it was confirmed that way; call anything else a lead.",
    callbacks
      ? `Some vulnerabilities never show in the response: blind injection, server-side request forgery, blind cross-site scripting. For those the harness runs a listener of its own. While exploring, the callback tool gives you an address and tells you whether the target called it. In a finding, write ${"{{CALLBACK}}"} in the proof and control commands where the address belongs, and leave expect out: the harness puts a fresh address there for each run and confirms only if the target calls during both proof runs and not during the control.${enforced ? " Your own commands cannot reach the listener, so do not try to call it yourself." : ""}`
      : "",
  ].filter(Boolean).join("\n");
}
