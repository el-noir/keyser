import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandbox, detectBackend } from "@agent-harness/core/sandbox.ts";
import { exec } from "@agent-harness/core/tools/bash.ts";
import type { Profile } from "@agent-harness/core/profile.ts";
import { EvidenceLog, verifyEvidence } from "../src/scope/evidence.ts";
import { checkExpectation, findingTool, judge, loadFindings, type Finding } from "../src/scope/findings.ts";
import { parseHead, startScopeProxy } from "../src/scope/proxy.ts";
import { reportHtml, reportMarkdown, reportSarif } from "../src/scope/report.ts";
import { covers, inScope, loadScope, parseTarget, saveScope, scopePrompt, type Scope } from "../src/scope/scope.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "keyser-scope-"));
const scopeOf = (targets: string[], extra: Partial<Scope> = {}): Scope => ({ name: "Lab test", targets: targets.map(parseTarget), authorizedBy: "Jane Doe, owner", rules: [], ratePerSecond: 200, active: true, created: "2027-01-01T00:00:00.000Z", ...extra });

describe("what counts as in scope", () => {
  test("targets are read from hosts, URLs, wildcards and address blocks", () => {
    expect(parseTarget("App.Test")).toEqual({ host: "app.test" });
    expect(parseTarget("https://app.test/login?x=1")).toEqual({ host: "app.test", port: 443 });
    expect(parseTarget("http://user:pw@app.test:8080/")).toEqual({ host: "app.test", port: 8080 });
    expect(parseTarget("*.lab.test")).toEqual({ host: "*.lab.test" });
    expect(parseTarget("10.0.0.0/24")).toEqual({ host: "10.0.0.0/24" });
    for (const bad of ["*.com", "0.0.0.0/0", "10.0.0.0/4", "not a host", "app.test:99999", ""]) expect(() => parseTarget(bad)).toThrow();
  });

  test("only the named hosts and ports pass, and look-alikes do not", () => {
    const scope = scopeOf(["app.test:8443", "*.lab.test", "10.0.0.0/24"]);
    expect(inScope(scope, "app.test", 8443).ok).toBe(true);
    expect(inScope(scope, "APP.test.", 8443).ok).toBe(true);
    expect(inScope(scope, "app.test", 443).ok).toBe(false);
    expect(inScope(scope, "a.b.lab.test", 80).ok).toBe(true);
    expect(inScope(scope, "lab.test", 80).ok).toBe(false);
    expect(inScope(scope, "evil-lab.test", 80).ok).toBe(false);
    expect(inScope(scope, "x.lab.test.evil.example", 80).ok).toBe(false);
    expect(inScope(scope, "10.0.0.77", 22).ok).toBe(true);
    expect(inScope(scope, "10.0.1.1", 22).ok).toBe(false);
    expect(inScope(scope, "169.254.169.254", 80)).toMatchObject({ ok: false, why: expect.stringContaining("not a target") });
    expect(covers(scope, "app.test")).toBe(true);
    expect(covers(scope, "other.test")).toBe(false);
    expect(covers(scope, "app.test", 8443)).toBe(true);
    expect(covers(scope, "app.test", 9000)).toBe(false);
  });

  test("nothing passes outside the dates or while switched off", () => {
    const scope = scopeOf(["app.test"], { from: "2027-01-10T00:00:00Z", until: "2027-01-20T00:00:00Z" });
    expect(inScope(scope, "app.test", 443, new Date("2027-01-15T00:00:00Z")).ok).toBe(true);
    expect(inScope(scope, "app.test", 443, new Date("2027-01-09T00:00:00Z")).why).toContain("does not start");
    expect(inScope(scope, "app.test", 443, new Date("2027-01-21T00:00:00Z")).why).toContain("ended");
    expect(inScope({ ...scope, active: false }, "app.test", 443, new Date("2027-01-15T00:00:00Z")).why).toContain("switched off");
  });

  test("a scope is saved and read back, and the model is told the targets and whether the lock is in force", () => {
    const file = join(tmp(), "e", "scope.json");
    expect(loadScope(file)).toBeUndefined();
    const scope = scopeOf(["app.test"], { rules: ["no testing of /payments"] });
    saveScope(file, scope);
    expect(loadScope(file)).toEqual(scope);
    const locked = scopePrompt(scope, true);
    expect(locked).toContain("app.test");
    expect(locked).toContain("no testing of /payments");
    expect(locked).toContain("Jane Doe, owner");
    expect(scopePrompt(scope, false)).not.toBe(locked);
  });
});

describe("the evidence log", () => {
  test("verifies when untouched and names the entry that was changed or removed", () => {
    const file = join(tmp(), "evidence.jsonl");
    const log = new EvidenceLog(file);
    log.add("start", { engagement: "Lab test" });
    log.add("request", { method: "GET", host: "app.test", port: 80, url: "http://app.test/" });
    log.add("blocked", { method: "GET", host: "evil.example", port: 80 });
    // A second writer picks up where the first left off, as a later session does.
    new EvidenceLog(file).add("finding", { id: "F-1" });
    const ok = verifyEvidence(file);
    expect(ok).toMatchObject({ ok: true });
    expect(ok.entries.map((e) => e.kind)).toEqual(["start", "request", "blocked", "finding"]);

    const lines = readFileSync(file, "utf8").trimEnd().split("\n");
    writeFileSync(file, [lines[0], lines[1]!.replace("app.test/", "app.test/other"), lines[2], lines[3]].join("\n") + "\n");
    expect(verifyEvidence(file)).toMatchObject({ ok: false, brokenAt: 2 });
    writeFileSync(file, [lines[0], lines[1], lines[3]].join("\n") + "\n");
    expect(verifyEvidence(file)).toMatchObject({ ok: false, brokenAt: 3 });
    expect(verifyEvidence(join(tmp(), "none.jsonl"))).toMatchObject({ ok: true, entries: [] });
  });
});

describe("the scope proxy", () => {
  test("reads plain and CONNECT requests and turns away anything else", () => {
    expect(parseHead("CONNECT app.test:443 HTTP/1.1\r\nHost: app.test:443")).toMatchObject({ method: "CONNECT", host: "app.test", port: 443 });
    expect(parseHead("GET http://app.test:8080/a?b=1 HTTP/1.1\r\nHost: app.test:8080\r\nProxy-Authorization: x")).toMatchObject({ method: "GET", host: "app.test", port: 8080, url: "http://app.test:8080/a?b=1" });
    expect(parseHead("GET http://[::1]:9000/ HTTP/1.1")).toMatchObject({ host: "::1", port: 9000 });
    expect(parseHead("GET /relative HTTP/1.1\r\nHost: app.test")).toBeUndefined();
    expect(parseHead("\x16\x03\x01 not http")).toBeUndefined();
  });

  test("lets requests to a target through, refuses the rest, and logs both", async () => {
    const lab = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => new Response(`lab ${new URL(req.url).pathname} ${req.headers.get("proxy-connection") ?? "clean"}`) });
    const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("MUST NOT BE REACHED") });
    const file = join(tmp(), "evidence.jsonl");
    const proxy = await startScopeProxy(() => scopeOf([`127.0.0.1:${lab.port}`]), new EvidenceLog(file));
    try {
      // Asked the way a proxy is asked, over a plain connection, so this machine's own proxy settings play no part.
      const ask = (url: string) =>
        new Promise<string>((resolve, reject) => {
          let got = "";
          const socket = connect(proxy.port, "127.0.0.1", () => socket.write(`GET ${url} HTTP/1.1\r\nHost: ${new URL(url).host}\r\nProxy-Connection: keep-alive\r\n\r\n`));
          socket.on("data", (chunk) => (got += chunk)).on("end", () => resolve(got)).on("error", reject);
        });
      const inside = await ask(`http://127.0.0.1:${lab.port}/hello`);
      expect(inside).toStartWith("HTTP/1.1 200");
      expect(inside).toContain("lab /hello clean");
      const outside = await ask(`http://127.0.0.1:${other.port}/x`);
      expect(outside).toStartWith("HTTP/1.1 403");
      expect(outside).toContain("Blocked by the scope lock");
      expect(proxy.counts()).toEqual({ allowed: 1, blocked: 1 });
      const check = verifyEvidence(file);
      expect(check.ok).toBe(true);
      expect(check.entries.map((e) => [e.kind, e.port])).toEqual([["request", lab.port], ["blocked", other.port]]);
    } finally {
      proxy.close();
      lab.stop(true);
      other.stop(true);
    }
  });
});

describe("findings", () => {
  test("an expectation that anything would match is turned away", () => {
    for (const weak of [".*", "", "a?", "^", "HTTP|"]) expect(() => checkExpectation(weak)).toThrow();
    expect(() => checkExpectation("(")).toThrow();
    expect(checkExpectation("root:x:0:0").test("root:x:0:0:root")).toBe(true);
  });

  test("confirmed only when the proof shows it every time and the control does not", () => {
    const p = /secret-42/;
    expect(judge(p, ["got secret-42", "got secret-42"], "nothing")).toMatchObject({ confirmed: true });
    expect(judge(p, ["nothing", "nothing"], "nothing")).toMatchObject({ confirmed: false, verdict: expect.stringContaining("did not appear") });
    expect(judge(p, ["got secret-42", "nothing"], "nothing")).toMatchObject({ confirmed: false, verdict: expect.stringContaining("only 1 of 2") });
    expect(judge(p, ["got secret-42", "got secret-42"], "also secret-42")).toMatchObject({ confirmed: false, verdict: expect.stringContaining("control") });
  });

  test("the tool runs the proof itself, so a claim with a proof that does not hold stays a lead", async () => {
    const dir = tmp();
    const file = join(dir, "findings.json");
    const evidence = join(dir, "evidence.jsonl");
    const tool = findingTool({ file, scope: () => scopeOf(["app.test"]), log: new EvidenceLog(evidence) });
    const ctx = { cwd: dir, profile: { bashTimeoutSec: 20 } as Profile, spillDir: join(dir, "spill") };
    const base = { severity: "high", target: "https://app.test/search", summary: "s", impact: "i", fix: "f" };
    const real = await tool.run({ ...base, title: "Real one", proof_command: "echo leaked: secret-42", expect: "secret-42", control_command: "echo nothing here" }, ctx);
    expect(String(real)).toContain("Confirmed and recorded as F-1");
    const claimed = await tool.run({ ...base, title: "Claimed one", proof_command: "echo all normal", expect: "secret-42", control_command: "echo nothing here" }, ctx);
    expect(String(claimed)).toContain("NOT confirmed");
    const reflected = await tool.run({ ...base, title: "Always there", proof_command: "echo secret-42 a", expect: "secret-42", control_command: "echo secret-42 b" }, ctx);
    expect(String(reflected)).toContain("NOT confirmed");
    expect(loadFindings(file).map((f) => [f.id, f.status])).toEqual([["F-1", "confirmed"], ["F-2", "unconfirmed"], ["F-3", "unconfirmed"]]);
    // A better proof under the same title replaces the lead and keeps its number.
    await tool.run({ ...base, title: "claimed one", proof_command: "echo secret-42", expect: "secret-42", control_command: "echo none" }, ctx);
    expect(loadFindings(file).map((f) => [f.id, f.status])).toEqual([["F-1", "confirmed"], ["F-2", "confirmed"], ["F-3", "unconfirmed"]]);
    expect(verifyEvidence(evidence).entries.filter((e) => e.kind === "finding")).toHaveLength(4);

    await expect(tool.run({ ...base, title: "Elsewhere", target: "https://other.example/", proof_command: "echo secret-42", expect: "secret-42", control_command: "echo none" }, ctx)).rejects.toThrow("not a target");
    await expect(tool.run({ ...base, title: "Same", proof_command: "echo secret-42", expect: "secret-42", control_command: "echo secret-42" }, ctx)).rejects.toThrow("same as the proof");
    // Where the lock counts what was sent, a proof that never went to the target confirms nothing.
    let sent = 0;
    const strict = findingTool({ file, scope: () => scopeOf(["app.test"]), sent: () => sent });
    expect(String(await strict.run({ ...base, title: "Printed, not found", proof_command: "echo secret-42", expect: "secret-42", control_command: "echo none" }, ctx))).toContain("sent nothing to a target");
    const reaching = findingTool({ file, scope: () => scopeOf(["app.test"]), sent: () => (sent += 2) });
    expect(String(await reaching.run({ ...base, title: "Printed, not found", proof_command: "echo secret-42", expect: "secret-42", control_command: "echo none" }, ctx))).toContain("Confirmed");
    await expect(tool.run({ ...base, severity: "terrifying", title: "x", proof_command: "echo a", expect: "secret", control_command: "echo b" }, ctx)).rejects.toThrow("severity");
  });
});

describe("the report", () => {
  const finding = (over: Partial<Finding>): Finding => ({ id: "F-1", title: "SQL injection in <search>", severity: "high", target: "https://app.test/search", summary: "The q parameter goes into the query as typed.", impact: "Every user's record can be read.", fix: "Use a parameterised query.", proof: { command: "curl 'https://app.test/search?q=%27 OR 1=1--'", expect: "admin@app.test", control: "curl 'https://app.test/search?q=shoes'" }, status: "confirmed", verdict: "the expected text appeared in 2 of 2 runs of the proof command and not in the control", observed: { proof: "admin@app.test", control: "shoes" }, time: "2027-01-15T10:00:00.000Z", ...over });
  const input = () => {
    const file = join(tmp(), "evidence.jsonl");
    const log = new EvidenceLog(file);
    log.add("request", { method: "GET", host: "app.test", port: 443 });
    log.add("blocked", { method: "GET", host: "evil.example", port: 80 });
    return { scope: scopeOf(["app.test"]), findings: [finding({ id: "F-2", title: "Maybe an open redirect", severity: "critical", status: "unconfirmed", verdict: "the expected text did not appear when the proof command was run" }), finding({})], evidence: verifyEvidence(file), evidenceFile: file, tool: "test 1.0", now: new Date("2027-01-16T00:00:00Z") };
  };

  test("confirmed findings and unconfirmed leads are kept apart, with the proof and who gave permission", () => {
    const md = reportMarkdown(input());
    expect(md).toContain("Jane Doe, owner");
    expect(md).toContain("SQL injection in <search>");
    expect(md).toContain("curl 'https://app.test/search?q=%27 OR 1=1--'");
    expect(md.indexOf("SQL injection")).toBeLessThan(md.indexOf("Maybe an open redirect"));
    expect(md).toContain("did not appear");
    expect(md).toMatch(/1 request/);
  });

  test("the page escapes what the target sent back, and the SARIF file lists only confirmed findings", () => {
    const html = reportHtml(input());
    expect(html).toContain("SQL injection in &lt;search&gt;");
    expect(html).not.toContain("<search>");
    const sarif = JSON.parse(reportSarif(input()));
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0].results).toHaveLength(1);
    expect(sarif.runs[0].results[0]).toMatchObject({ ruleId: "F-1", level: "error" });
  });
});

describe.skipIf(detectBackend() !== "bwrap")("the lock on commands, under bubblewrap", () => {
  test("a command reaches a target, cannot reach anything else even when it ignores the proxy, and keeps its exit code", async () => {
    const lab = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("lab page") });
    const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("MUST NOT BE REACHED") });
    const cwd = join(tmp(), "work");
    mkdirSync(cwd);
    const proxy = await startScopeProxy(() => scopeOf([`127.0.0.1:${lab.port}`]));
    const sandbox = { ...createSandbox({ mode: "on", cwd, backend: "bwrap" }), via: { socket: proxy.socket!, port: proxy.port, helper: [process.execPath, join(import.meta.dir, "../src/scope/bridge.ts"), proxy.socket!, String(proxy.port)] } };
    const full = (command: string) => exec(command, { cwd, timeoutMs: 30_000, cap: 10_000, sandbox });
    const run = async (command: string) => (await full(command)).output;
    try {
      expect(await run(`curl -sS http://127.0.0.1:${lab.port}/`)).toContain("lab page");
      expect(await run(`curl -sS http://127.0.0.1:${other.port}/`)).toContain("Blocked by the scope lock");
      const direct = await run(`curl -sS --noproxy '*' --max-time 3 http://127.0.0.1:${other.port}/; echo "code $?"`);
      expect(direct).not.toContain("MUST NOT BE REACHED");
      expect(direct).not.toContain("code 0");
      expect((await full("exit 7")).exitCode).toBe(7);
      expect(proxy.counts()).toEqual({ allowed: 1, blocked: 1 });
    } finally {
      proxy.close();
      lab.stop(true);
      other.stop(true);
    }
  }, 60_000);
});
