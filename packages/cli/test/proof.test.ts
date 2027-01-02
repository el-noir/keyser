import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SnapshotStore } from "@agent-harness/tools/snapshots.ts";
import { buildReceipt, receiptMarkdown, receiptText, type TraceEvent } from "../src/proof/receipt.ts";
import { redact, replayHtml, replaySteps } from "../src/proof/replay.ts";
import { redoStep, rewindPoints, rewindTo, undoStep } from "../src/session/history.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "keyser-proof-"));
let clock = 0;
const ev = (type: string, data: Record<string, unknown> = {}): TraceEvent => ({ t: new Date(1_800_000_000_000 + clock++ * 1000).toISOString(), type, ...data });
const call = (turn: number, name: string, input: Record<string, unknown>, failed = false, output = "") => [ev("model", { turn, text: "", tool_calls: [{ id: `c${turn}`, name, input }], usage: { input: 10, output: 2 } }), ev("tool", { turn, id: `c${turn}`, name, is_error: failed, output })];

const fixRun = (): TraceEvent[] => [
  ev("session", { model: "lab/m", cwd: "/p" }),
  ev("user", { text: "RULES\n\nThe total ignores quantity" }),
  ...call(1, "write", { path: "t.js", content: "x" }),
  ...call(2, "bash", { command: "node t.js" }, true, "expected 6, got 2\n\n[exit code 1]"),
  ...call(3, "edit", { path: "calc.js", old: "a", new: "b" }),
  ...call(4, "bash", { command: "git status" }),
  ...call(5, "bash", { command: "node t.js" }),
  ev("model", { turn: 6, text: "Fixed.", tool_calls: [] }),
  ev("end", { status: "done", turns: 6, cost_usd: 0.0312, duration_ms: 4200 }),
];

test("a receipt names the command that failed before the change and passed after it", () => {
  const r = buildReceipt(fixRun())!;
  expect(r.result).toBe("fail-first");
  expect(r.proof).toMatchObject({ command: "node t.js", failedAt: 2, passedAt: 5 });
  expect(r.task).toBe("The total ignores quantity");
  expect(r.files.map((f) => f.path)).toEqual(["t.js", "calc.js"]);
  expect(r).toMatchObject({ steps: 6, costUsd: 0.0312, seconds: 4.2 });
  const text = receiptText(r);
  expect(text).toContain("PROVED, test first");
  expect(text).toContain("before the change: failed (step 2)");
  expect(receiptMarkdown(r)).toContain("expected 6, got 2");
});

test("a change with nothing run after it, or a failing last command, is not proved", () => {
  const edited = [ev("session", { model: "m" }), ev("user", { text: "do it" }), ...call(1, "edit", { path: "a.ts" }), ...call(2, "bash", { command: "cat a.ts" }), ev("end", { status: "done", turns: 2, cost_usd: null, duration_ms: 10 })];
  expect(buildReceipt(edited)).toMatchObject({ result: "unverified", why: "files were changed and nothing was run afterwards", costUsd: null });
  const failing = [ev("user", { text: "do it" }), ...call(1, "edit", { path: "a.ts" }), ...call(2, "bash", { command: "bun test" }, true, "1 fail"), ev("end", { status: "done", turns: 2, duration_ms: 10 })];
  expect(buildReceipt(failing)).toMatchObject({ result: "unverified", ran: [{ command: "bun test", passed: false }] });
  const passing = [ev("user", { text: "do it" }), ...call(1, "edit", { path: "a.ts" }), ...call(2, "bash", { command: "bun test" }), ev("end", { status: "done", turns: 2, duration_ms: 10 })];
  expect(buildReceipt(passing)!.result).toBe("proved");
  // What the harness was told by the gate wins over what the commands looked like.
  expect(buildReceipt([...passing.slice(0, -1), ev("end", { status: "done", unverified: "check_failed", turns: 2, duration_ms: 10 })])).toMatchObject({ result: "unverified", why: "the check command still fails" });
});

test("the check command the harness ran is on the receipt, with its state before the work when known", () => {
  const events = [ev("user", { text: "fix" }), ev("baseline", { command: "bun test", exitCode: 1, timedOut: false, ms: 900, tail: "1 fail" }), ...call(1, "edit", { path: "a.ts" }), ev("gate", { turn: 2, pass: true, ran: { command: "bun test", exitCode: 0, timedOut: false, ms: 1500, tail: "" } }), ev("end", { status: "done", turns: 2, duration_ms: 10 })];
  const r = buildReceipt(events)!;
  expect(r.result).toBe("fail-first");
  expect(r.check).toEqual({ command: "bun test", before: "failed", after: "passed", seconds: 1.5 });
});

test("only the latest run counts, its cost is its own, and a run that changed nothing has no receipt", () => {
  const two = [...fixRun(), ev("user", { text: "now rename it" }), ...call(7, "edit", { path: "b.ts" }), ...call(8, "bash", { command: "bun test" }), ev("end", { status: "done", turns: 8, cost_usd: 0.05, duration_ms: 6000 })];
  expect(buildReceipt(two)).toMatchObject({ task: "now rename it", steps: 2, costUsd: 0.0188, seconds: 1.8, result: "proved" });
  expect(buildReceipt([...fixRun(), ev("user", { text: "what is this?" }), ...call(7, "bash", { command: "ls" }), ev("end", { status: "done", turns: 7, duration_ms: 1 })])).toBeUndefined();
  // Snapshots know what commands changed, and replace the list read from the trace.
  expect(buildReceipt(fixRun(), [{ path: "out.log", status: "new", added: 1, removed: 0 }])!.files).toEqual([{ path: "out.log", status: "new", added: 1, removed: 0 }]);
});

test("the replay page holds every step, hides what looks like a secret, and cannot be broken out of", () => {
  const events = [...fixRun().slice(0, 2), ...call(1, "bash", { command: "curl -H 'Authorization: Bearer abcdefghijklmnop1234' https://x" }, false, "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwx\n</script><script>alert(1)</script>"), ev("end", { status: "done", turns: 1, duration_ms: 5 })];
  expect(replaySteps(events).map((s) => s.kind)).toEqual(["user", "tool", "end"]);
  const html = replayHtml(events);
  expect(html).not.toContain("abcdefghijklmnop1234");
  expect(html).not.toContain("sk-proj-");
  expect(html).not.toContain("</script><script>alert");
  expect(html).toContain("The total ignores quantity");
  expect(redact("token ghp_abcdefghijklmnopqrstuvwxyz0123 and AKIAABCDEFGHIJKLMNOP")).toBe("token [hidden] and [hidden]");
  expect(redact("PASSWORD=hunter2hunter2 next")).toBe("PASSWORD=[hidden] next");
});

test("the replay says where an answer was lost and asked for again", () => {
  const run = fixRun();
  run.splice(2, 0, ev("retry", { trouble: "network", attempt: 1, wait_ms: 2100, error: "socket closed" }), ev("retry", { trouble: "empty", attempt: 1, wait_ms: 0 }));
  expect(replaySteps(run).slice(1, 3)).toMatchObject([{ kind: "note", title: "No whole answer came. Asked again after 2 s", body: "socket closed" }, { kind: "note", title: "The model answered with nothing. Asked again" }]);
});

test("undo steps back through what commands changed, redo returns it, and rewind restores a message's moment", () => {
  const cwd = tmp();
  const store = SnapshotStore.open(join(tmp(), "s"), cwd)!;
  const notes: string[] = [];
  const messages = [1, 2, 3, 4, 5, 6] as unknown[];
  const agent = { steer: (t: string) => void notes.push(t), messages, rewindTo: (n: number) => { messages.length = n; return true; } } as never;
  writeFileSync(join(cwd, "a.txt"), "v1");
  store.take({ kind: "run", label: "first message", messages: 0 });
  store.take({ kind: "tools", label: "run ls" });
  store.take({ kind: "tools", label: "run build" });
  writeFileSync(join(cwd, "built.bin"), "x");
  store.take({ kind: "run", label: "second message", messages: 4 });
  store.take({ kind: "tools", label: "edit a.txt" });
  writeFileSync(join(cwd, "a.txt"), "v2");

  expect(undoStep(store, agent)).toEqual({ title: "edit a.txt", lines: ["restored a.txt"] });
  expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("v1");
  expect(notes[0]).toContain('undid your step "edit a.txt"');
  expect(redoStep(store, agent)!.lines).toEqual(["restored a.txt"]);
  expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("v2");
  expect(redoStep(store, agent)).toBeUndefined();

  // The step that changed nothing ("run ls") is skipped: one undo always undoes something.
  store.take({ kind: "tools", label: "edit a.txt again" });
  expect(undoStep(store, agent)!.title).toBe("run build");
  expect(existsSync(join(cwd, "built.bin"))).toBe(false);
  expect(undoStep(store, agent)).toBeUndefined();

  writeFileSync(join(cwd, "a.txt"), "v3");
  expect(rewindPoints(store).map((p) => p.label)).toEqual(["first message"]);
  const back = rewindTo(store, agent, rewindPoints(store)[0]!.id);
  expect(back).toMatchObject({ conversation: true, empty: true, lines: ["restored a.txt"] });
  expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("v1");
  // A dozen git calls. On a busy Windows runner they can take longer than the default five seconds.
}, 30_000);

test("the receipt in plain words says the same thing without the jargon, and never more than was shown", () => {
  const proved = receiptText(buildReceipt(fixRun())!, true);
  expect(proved).toContain("PROVED: the problem was shown to exist, and then shown to be gone.");
  expect(proved).toContain("2 files changed");
  expect(proved).toContain("A test of the problem failed before the change and passed after it.");
  expect(proved).toContain("The test was: node t.js");
  expect(proved).toContain("None of this is the AI model's own word.");
  expect(proved).toContain("$0.03, 6 steps, 4 seconds");
  const edited = [ev("session", { model: "m" }), ev("user", { text: "do it" }), ...call(1, "edit", { path: "a.ts" }), ev("end", { status: "done", turns: 1, cost_usd: null, duration_ms: 10 })];
  const unproved = receiptText(buildReceipt(edited)!, true);
  expect(unproved).toContain("NOT PROVED: nothing shows that this change works yet.");
  expect(unproved).toContain("Nothing was run after the last change.");
  expect(unproved).not.toContain("AI model's own word");
  expect(unproved).toContain("Treat this as untested.");
});
