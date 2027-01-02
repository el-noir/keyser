import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Agent } from "../../src/loop/agent.ts";
import { CompletionGate, onlyLooks, type GateOptions, type GateVerdict } from "../../src/proof/gate.ts";
import { toolsFor } from "../../src/tools/index.ts";
import { profile, ScriptedProvider, tmp, type Step } from "../helpers.ts";

function make(steps: Step[], gateOptions: GateOptions = {}) {
  const cwd = tmp();
  const provider = new ScriptedProvider(steps);
  const p = profile();
  const seen: (GateVerdict | "checking")[] = [];
  const agent = new Agent({ provider, profile: p, model: "t/x", system: "S", tools: toolsFor(p), cwd, spillDir: join(cwd, ".spill"), gate: new CompletionGate(gateOptions), onGate: (v) => seen.push(v) });
  const userTexts = () => provider.requests.at(-1)!.messages.filter((m) => m.role === "user").map((m) => m.text);
  return { cwd, provider, agent, seen, userTexts };
}

const edit = { name: "write", input: { path: "a.txt", content: "new" } };

describe("completion gate", () => {
  test("a run that changes nothing finishes at once, with no extra model call", async () => {
    const t = make([{ calls: [{ name: "bash", input: { command: "ls" } }] }, { text: "it is a folder" }]);
    const r = await t.agent.run("what is here?");
    expect(r.status).toBe("done");
    expect(r.unverified).toBeUndefined();
    expect(t.provider.requests).toHaveLength(2);
    expect(t.seen).toEqual(["checking", { pass: true }]);
  });

  test("an edit with nothing run after it sends the model back once", async () => {
    const t = make([{ calls: [edit] }, { calls: [{ name: "bash", input: { command: "cat a.txt && git status" } }] }, { text: "done" }, { calls: [{ name: "bash", input: { command: "test -f a.txt" } }] }, { text: "verified" }]);
    const r = await t.agent.run("change a");
    expect(r.text).toBe("verified");
    expect(r.unverified).toBeUndefined();
    expect(t.userTexts()[1]).toContain("you changed these files and ran nothing afterwards");
    expect(t.userTexts()[1]).toContain("a.txt");
    expect(t.seen.filter((v) => v !== "checking").map((v) => (v as GateVerdict).pass)).toEqual([false, true]);
  });

  test("the model may answer that it cannot verify; the run ends and says so", async () => {
    const t = make([{ calls: [edit] }, { text: "done" }, { text: "Unverified: nothing here can run it." }]);
    const r = await t.agent.run("change a");
    expect(r.status).toBe("done");
    expect(t.provider.requests).toHaveLength(3);
    expect(r.text).toContain("Unverified");
  });

  test("verified work passes without a word", async () => {
    const t = make([{ calls: [edit] }, { calls: [{ name: "bash", input: { command: "test -f a.txt" } }] }, { text: "done" }]);
    await t.agent.run("change a");
    expect(t.provider.requests).toHaveLength(3);
    expect(t.userTexts()).toHaveLength(1);
  });

  test("a command the user stopped has not failed, so the next message is not about it", async () => {
    const t = make([{ calls: [edit, { name: "bash", input: { command: "test -f a.txt" } }, { name: "bash", input: { command: "sleep 20" } }, { name: "bash", input: { command: "npm publish" } }] }, { text: "It is a script." }]);
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 700);
    expect((await t.agent.run("go", abort.signal)).status).toBe("aborted");
    const r = await t.agent.run("stop, never mind. What is this?");
    expect(r.status).toBe("done");
    expect(t.provider.requests).toHaveLength(2);
  });

  test("a failing last command is called out", async () => {
    const t = make([{ calls: [{ name: "bash", input: { command: "exit 7" } }] }, { text: "done" }, { text: "it does not matter because of X" }]);
    await t.agent.run("go");
    expect(t.userTexts()[1]).toContain("your last command failed");
    expect(t.userTexts()[1]).toContain("exit 7");
  });

  test("a check command must pass, and its output goes back to the model", async () => {
    const t = make(
      [{ calls: [edit] }, { text: "done" }, { calls: [{ name: "write", input: { path: "ok", content: "" } }] }, { text: "fixed" }],
      { check: "test -f ok || { echo missing ok; exit 2; }" },
    );
    const r = await t.agent.run("change a");
    expect(r.text).toBe("fixed");
    expect(r.unverified).toBeUndefined();
    expect(t.userTexts()[1]).toContain("failed with exit code 2");
    expect(t.userTexts()[1]).toContain("missing ok");
    expect(t.seen.at(-1)).toMatchObject({ pass: true });
  });

  test("a check that never passes stops after the limit and the run is reported unverified", async () => {
    const t = make([{ calls: [edit] }, { text: "done" }, { text: "done again" }, { text: "really done" }], { check: "exit 1", maxPushbacks: 2 });
    const r = await t.agent.run("change a");
    expect(r.status).toBe("done");
    expect(r.unverified).toBe("check_failed");
    expect(t.provider.requests).toHaveLength(4);
  });

  test("the check is skipped when nothing changed, and the limit resets on the next run", async () => {
    const t = make([{ text: "hello" }, { calls: [edit] }, { text: "done" }, { text: "cannot fix" }], { check: "exit 1", maxPushbacks: 1 });
    expect((await t.agent.run("hi")).unverified).toBeUndefined();
    expect(t.seen).toEqual(["checking", { pass: true }]);
    const r = await t.agent.run("change a");
    expect(r.unverified).toBe("check_failed");
    expect(t.provider.requests).toHaveLength(4);
  });

  test("looking is not verifying", () => {
    for (const c of ["ls -la", "cat a.txt | head -5", "git diff && git status", "grep -rn foo src; pwd"]) expect(onlyLooks(c)).toBe(true);
    for (const c of ["npm test", "cd app && bun test", "python main.py", "git commit -m x", "catalog build"]) expect(onlyLooks(c)).toBe(false);
  });
});

describe("fail first", () => {
  const test1 = { name: "write", input: { path: "t.sh", content: "grep -q fixed a.txt" } };
  const fix = { name: "write", input: { path: "a.txt", content: "fixed" } };
  const runTest = { name: "bash", input: { command: "bash t.sh" } };

  test("a command that fails before the change and passes after it is the proof", async () => {
    const t = make([{ calls: [test1] }, { calls: [runTest] }, { calls: [fix] }, { calls: [runTest] }, { text: "fixed" }], { rule: false, failFirst: true });
    const r = await t.agent.run("a.txt is wrong");
    expect(r.unverified).toBeUndefined();
    expect(t.provider.requests).toHaveLength(5);
    // The model is told the order of work up front, ahead of the task.
    expect(t.userTexts()[0]).toMatch(/^Prove this test-first[\s\S]*a\.txt is wrong$/);
  });

  test("a fix with no failing test first is sent back, and ends unproved if none comes", async () => {
    const t = make([{ calls: [fix] }, { calls: [{ name: "bash", input: { command: "grep -q fixed a.txt" } }] }, { text: "fixed" }, { text: "no test can be written" }], { rule: false, failFirst: true, maxPushbacks: 1 });
    const r = await t.agent.run("a.txt is wrong");
    expect(t.userTexts().at(-1)).toContain("no command has yet failed before your change and passed after it");
    expect(r.unverified).toBe("no_failing_test");
  });

  test("a different command passing afterwards is not the proof", async () => {
    const t = make([{ calls: [test1] }, { calls: [runTest] }, { calls: [fix] }, { calls: [{ name: "bash", input: { command: "bash t.sh && true" } }] }, { text: "fixed" }, { text: "still fixed" }], { rule: false, failFirst: true, maxPushbacks: 1 });
    expect((await t.agent.run("a.txt is wrong")).unverified).toBe("no_failing_test");
  });

  test("with a check command, the check failing before the work and passing after is the proof", async () => {
    const t = make([{ calls: [fix] }, { text: "fixed" }], { check: "grep -q fixed a.txt", failFirst: true });
    const r = await t.agent.run("a.txt is wrong");
    expect(r.unverified).toBeUndefined();
    expect(t.provider.requests).toHaveLength(2);
  });

  test("a run that changes no files is not asked for a test, and a gate with nothing to check stays silent", async () => {
    const t = make([{ text: "it is fine" }], { rule: false, failFirst: true });
    expect((await t.agent.run("is a.txt wrong?")).unverified).toBeUndefined();
    const off = make([{ calls: [fix] }, { text: "done" }], { rule: false });
    expect((await off.agent.run("change a")).unverified).toBeUndefined();
    expect(off.seen).toEqual([]);
  });
});

test("an edit to documentation alone does not send the model back: nothing can be run to prove prose", async () => {
  const t = make([{ calls: [{ name: "write", input: { path: "docs/NOTES.md", content: "new" } }] }, { text: "done" }]);
  const r = await t.agent.run("fix the wording");
  expect(t.provider.requests).toHaveLength(2);
  expect(r.unverified).toBeUndefined();
  // Code changed in the same run is still held to the rule.
  const both = make([{ calls: [{ name: "write", input: { path: "README.md", content: "new" } }, edit] }, { text: "done" }, { text: "Unverified." }]);
  await both.agent.run("change both");
  expect(both.provider.requests).toHaveLength(3);
});
