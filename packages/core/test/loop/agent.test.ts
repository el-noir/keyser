import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Agent } from "../../src/loop/agent.ts";
import { toolsFor } from "../../src/tools/index.ts";
import { FileTrace } from "../../src/trace.ts";
import type { Message } from "../../src/types.ts";
import { profile, ScriptedProvider, tmp, type Step } from "../helpers.ts";

function make(steps: Step[], over: { maxTurns?: number; maxCostUsd?: number; price?: boolean; hook?: (turn: number) => void; signal?: AbortSignal; approve?: (call: { name: string }) => Promise<true | string>; onStep?: () => Promise<void> } = {}) {
  const cwd = tmp();
  const traceDir = join(cwd, ".trace");
  const provider = new ScriptedProvider(steps, over.hook);
  const p = profile(over.price ? { price: { input: 10, output: 100 } } : {});
  const agent = new Agent({
    provider, profile: p, model: "test/scripted", system: "SYSTEM", tools: toolsFor(p), cwd,
    spillDir: join(traceDir, "outputs"), trace: new FileTrace(traceDir), maxTurns: over.maxTurns, maxCostUsd: over.maxCostUsd, signal: over.signal, approve: over.approve, onStep: over.onStep,
  });
  const summary = () => JSON.parse(readFileSync(join(traceDir, "summary.json"), "utf8"));
  const events = () => readFileSync(join(traceDir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return { cwd, provider, agent, summary, events };
}

const roles = (messages: Message[]) => messages.map((m) => m.role).join(" ");

describe("agent loop", () => {
  test("runs tools until the model answers, and records the trace", async () => {
    const t = make([
      { calls: [{ name: "write", input: { path: "hello.txt", content: "hi\n" } }] },
      { text: "Reading it back.", calls: [{ name: "read", input: { path: "hello.txt" } }, { name: "bash", input: { command: "wc -c < hello.txt" } }] },
      { text: "Done: wrote hello.txt." },
    ], { price: true });
    const result = await t.agent.run("make hello.txt");
    expect(result.status).toBe("done");
    expect(result.text).toBe("Done: wrote hello.txt.");
    expect(readFileSync(join(t.cwd, "hello.txt"), "utf8")).toBe("hi\n");
    expect(roles(t.agent.messages)).toBe("user assistant tool assistant tool assistant");
    const second = t.agent.messages[4] as Extract<Message, { role: "tool" }>;
    expect(second.results.map((r) => r.output)).toEqual(["hi", "3"]);

    const s = t.summary();
    expect(s).toMatchObject({ model: "test/scripted", stop: "done", turns: 3, input_tokens: 465, output_tokens: 30, cache_read_tokens: 150, cache_write_tokens: 15 });
    // 300 uncached in + 150 read at 0.1x + 15 written at 1.25x, at $10/M; 30 out at $100/M.
    expect(s.cost_usd).toBeCloseTo((300 * 10 + 150 * 1 + 15 * 12.5 + 30 * 100) / 1e6, 6);
    expect(t.events().map((e) => e.type)).toEqual(["session", "user", "model", "tool", "model", "tool", "tool", "model", "end"]);
    expect(t.events()[0]).toMatchObject({ system: "SYSTEM", profile: "test" });
  });

  test("the prefix never changes between calls", async () => {
    const t = make([{ calls: [{ name: "bash", input: { command: "echo 1" } }] }, { calls: [{ name: "bash", input: { command: "echo 2" } }] }, { text: "ok" }]);
    await t.agent.run("go");
    const [a, b, c] = t.provider.requests;
    expect(b!.system).toBe(a!.system);
    expect(b!.tools).toEqual(a!.tools);
    expect(b!.messages.slice(0, a!.messages.length)).toEqual(a!.messages);
    expect(c!.messages.slice(0, b!.messages.length)).toEqual(b!.messages);
  });

  test("tool errors go back to the model instead of ending the run", async () => {
    const t = make([{ calls: [{ name: "read", input: { path: "missing.txt" } }, { name: "nope", input: {} }] }, { text: "recovered" }]);
    const result = await t.agent.run("go");
    expect(result.status).toBe("done");
    const results = (t.agent.messages[2] as Extract<Message, { role: "tool" }>).results;
    expect(results.map((r) => r.isError)).toEqual([true, true]);
    expect(results[0]!.output).toBe("File not found: missing.txt");
  });

  test("steering is delivered before the next model call, and holds the run open", async () => {
    let agent: Agent;
    const t = make([{ calls: [{ name: "bash", input: { command: "echo working" } }] }, { text: "finished the first plan" }, { text: "switched to tabs" }], {
      hook: (turn) => { if (turn === 1) agent.steer("use tabs"); if (turn === 2) agent.steer("and add a test"); },
    });
    agent = t.agent;
    const result = await agent.run("format the file");
    expect(result.text).toBe("switched to tabs");
    expect(roles(agent.messages)).toBe("user assistant tool user assistant user assistant");
    expect(agent.messages[3]).toEqual({ role: "user", text: "use tabs", typed: "use tabs", during: true });
    expect(agent.messages[5]).toEqual({ role: "user", text: "and add a test", typed: "and add a test", during: true });
  });

  test("a cut-off turn is resumed, and its tool calls are not run", async () => {
    const t = make([
      { text: "The answer is", stop: "max_tokens" },
      { calls: [{ name: "write", input: { path: "partial.txt", content: "half" } }], stop: "max_tokens" },
      { text: " complete." },
    ]);
    const result = await t.agent.run("go");
    expect(result.status).toBe("done");
    expect(roles(t.agent.messages)).toBe("user assistant user assistant tool assistant");
    expect((t.agent.messages[2] as { text: string }).text).toContain("cut off");
    const skipped = (t.agent.messages[4] as Extract<Message, { role: "tool" }>).results[0]!;
    expect(skipped.isError).toBe(true);
    expect(skipped.output).toContain("was not run");
    expect(await Bun.file(join(t.cwd, "partial.txt")).exists()).toBe(false);
  });

  test("gives up after repeated cut-offs", async () => {
    const t = make(Array.from({ length: 6 }, () => ({ text: "x", stop: "max_tokens" as const })));
    const result = await t.agent.run("go");
    expect(result.status).toBe("error");
    expect(result.error).toContain("output limit");
    expect(t.provider.requests).toHaveLength(4);
  });

  test("a paused turn is sent back unchanged", async () => {
    const t = make([{ text: "thinking", stop: "pause" }, { text: "done" }]);
    expect((await t.agent.run("go")).status).toBe("done");
    expect(roles(t.agent.messages)).toBe("user assistant assistant");
  });

  test("a model that repeats the same failing step is told once, then stopped, even with no turn limit", async () => {
    const stuck = Array.from({ length: 20 }, () => ({ calls: [{ name: "read", input: { path: "missing.txt" } }] }));
    const t = make(stuck, { maxTurns: Infinity });
    const result = await t.agent.run("go");
    expect(result.status).toBe("error");
    expect(result.error).toContain("repeated the same step 6 times");
    expect(t.summary().turns).toBe(6);
    // The warning reached the model after the third failure.
    expect(t.agent.messages.some((m) => m.role === "user" && m.text.includes("same call several times"))).toBe(true);
    expect(t.events().filter((e) => e.type === "stuck").map((e) => e.kind)).toEqual(["warning", "stopped"]);

    // Different steps, or the same step with a different result, are not a loop.
    const moving = Array.from({ length: 9 }, (_, i) => ({ calls: [{ name: "read", input: { path: `missing-${i}.txt` } }] }));
    expect((await make([...moving, { text: "done" }], { maxTurns: Infinity }).agent.run("go")).status).toBe("done");
  });

  test("stops at the turn limit, the cost limit, and on refusal", async () => {
    const loop = Array.from({ length: 10 }, () => ({ calls: [{ name: "bash", input: { command: "true" } }] }));
    const turns = make(loop, { maxTurns: 3 });
    expect((await turns.agent.run("go")).status).toBe("max_turns");
    expect(turns.summary()).toMatchObject({ stop: "max_turns", turns: 3 });

    const cost = make(loop, { price: true, maxCostUsd: 0.004 });
    expect((await cost.agent.run("go")).status).toBe("max_cost");
    expect(cost.summary().turns).toBe(2);

    const refused = make([{ stop: "refusal" }]);
    expect((await refused.agent.run("go")).status).toBe("refusal");
  });

  test("provider failures end the run as an error with usage kept", async () => {
    const t = make([{ calls: [{ name: "bash", input: { command: "true" } }] }]);
    const result = await t.agent.run("go");
    expect(result.status).toBe("error");
    expect(result.error).toBe("script ran out");
    expect(t.summary()).toMatchObject({ stop: "error", turns: 1, input_tokens: 155, error: "script ran out" });
  });

  test("summary.json says running while the run is in flight, and abort stops a running command", async () => {
    const abort = new AbortController();
    let seen: unknown;
    const t = make([{ calls: [{ name: "bash", input: { command: "sleep 30" } }] }, { text: "never" }], {
      signal: abort.signal,
      hook: () => { seen = t.summary().stop; setTimeout(() => abort.abort(new Error("stop")), 150); },
    });
    const started = Date.now();
    const result = await t.agent.run("go");
    expect(seen).toBe("running");
    expect(result.status).toBe("aborted");
    expect(Date.now() - started).toBeLessThan(5000);
    expect(t.summary()).toMatchObject({ stop: "aborted", turns: 1 });
  });

  test("an answer that is stopped half written stays in the conversation as far as it got", async () => {
    const abort = new AbortController();
    const cwd = tmp();
    const p = profile();
    const agent = new Agent({
      provider: {
        complete: (_, { signal, onText }) => new Promise((_resolve, reject) => {
          onText?.("The first half");
          onText?.(" of it. ");
          signal?.addEventListener("abort", () => reject(new Error("stopped")));
          setTimeout(() => abort.abort(new Error("stop")), 20);
        }),
      },
      profile: p, model: "test/scripted", system: "SYSTEM", tools: toolsFor(p), cwd, spillDir: join(cwd, ".trace", "outputs"), trace: new FileTrace(join(cwd, ".trace")),
    });
    const result = await agent.run("go", abort.signal);
    expect(result.status).toBe("aborted");
    expect(agent.messages.at(-1)).toEqual({ role: "assistant", text: "The first half of it.", toolCalls: [] });
  });

  test("a second run continues the same conversation", async () => {
    const t = make([{ text: "first" }, { text: "second" }]);
    await t.agent.run("one");
    const result = await t.agent.run("two");
    expect(result.text).toBe("second");
    expect(roles(t.agent.messages)).toBe("user assistant user assistant");
    expect(t.summary().turns).toBe(2);
    writeFileSync(join(t.cwd, "x"), "");
  });
});

describe("approval and interrupting", () => {
  test("a declined call is not run and the model is told why; read-only calls are never asked about", async () => {
    const asked: string[] = [];
    const t = make([
      { calls: [{ name: "write", input: { path: "a.txt", content: "a\n" } }, { name: "read", input: { path: "missing.txt" } }, { name: "bash", input: { command: "echo hi > b.txt" } }] },
      { text: "ok" },
    ], { approve: async (call) => { asked.push(call.name); return call.name === "bash" ? "Use the write tool." : true; } });
    const result = await t.agent.run("go");
    expect(result.status).toBe("done");
    expect(asked).toEqual(["write", "bash"]);
    expect(existsSync(join(t.cwd, "a.txt"))).toBe(true);
    expect(existsSync(join(t.cwd, "b.txt"))).toBe(false);
    const results = (t.agent.messages[2] as Extract<Message, { role: "tool" }>).results;
    expect(results.map((r) => r.name)).toEqual(["write", "read", "bash"]);
    expect(results[2]).toMatchObject({ isError: true, output: "The user declined this call, so it was not run. Use the write tool." });
  });

  test("what is typed while a failed run is still recording the folder joins the conversation", async () => {
    const t = make([], { onStep: () => Bun.sleep(60) });
    const run = t.agent.run("go");
    await Bun.sleep(20);
    t.agent.steer("and the tests");
    expect((await run).status).toBe("error");
    expect(t.agent.messages.map((m) => (m.role === "user" ? m.text : m.role))).toEqual(["go", "and the tests"]);
  });

  test("a stop at a question is not followed by the next question", async () => {
    const stop = new AbortController();
    const asked: string[] = [];
    const t = make([{ calls: [{ name: "bash", input: { command: "echo hi" } }, { name: "write", input: { path: "a.txt", content: "a\n" } }] }], {
      approve: async (call) => { asked.push(call.name); stop.abort(new Error("interrupted")); return ""; },
    });
    expect((await t.agent.run("go", stop.signal)).status).toBe("aborted");
    expect(asked).toEqual(["bash"]);
    expect(existsSync(join(t.cwd, "a.txt"))).toBe(false);
    expect(roles(t.agent.messages)).toBe("user assistant tool");
  });

  test("a signal passed to run stops that run only, and the conversation carries on", async () => {
    const stop = new AbortController();
    const t = make([
      { calls: [{ name: "bash", input: { command: "sleep 30" } }] },
      { text: "carried on" },
    ], { hook: (turn) => { if (turn === 1) setTimeout(() => stop.abort(new Error("interrupted")), 50); } });
    const first = await t.agent.run("wait", stop.signal);
    expect(first.status).toBe("aborted");
    // Every call the model made has a result, so the next request is one a provider accepts.
    expect(roles(t.agent.messages)).toBe("user assistant tool");
    const second = await t.agent.run("never mind");
    expect(second).toMatchObject({ status: "done", text: "carried on" });
  });
});


test("a task near its budget is told to wrap up, is stopped at it, and the next task starts from zero", async () => {
  // Each scripted turn costs a little over $0.0021.
  const loop = Array.from({ length: 20 }, () => ({ calls: [{ name: "bash", input: { command: "true" } }] }));
  const seen: string[] = [];
  const t = make(loop, { price: true });
  (t.agent as unknown as { opts: { onBudget: (e: { kind: string }) => void } }).opts.onBudget = (e) => seen.push(e.kind);
  t.agent.budgetUsd = 0.01;
  const first = await t.agent.run("go");
  expect(first.status).toBe("max_cost");
  expect(first.summary.turns).toBe(5);
  expect(seen).toEqual(["warning", "stopped"]);
  const notes = t.agent.messages.filter((m) => m.role === "user" && m.text.includes("four fifths of the budget"));
  expect(notes).toHaveLength(1);
  expect(t.events().filter((e) => e.type === "budget").map((e) => e.kind)).toEqual(["warning", "stopped"]);
  // The limit is per task: the second one gets the whole amount again, not what is left of the first.
  const second = await t.agent.run("continue");
  expect(second.status).toBe("max_cost");
  expect(second.summary.turns).toBe(10);

  // Without a known price nothing can be counted, so the limit does not stop the work.
  const free = make([{ calls: [{ name: "bash", input: { command: "true" } }] }, { text: "done" }]);
  free.agent.budgetUsd = 0.000001;
  expect((await free.agent.run("go")).status).toBe("done");
});

test("a note queued before the next message reaches the model ahead of it", async () => {
  // Sent while a run was being interrupted, or left by an undo: it was said first, so it must be read first.
  const { agent, provider } = make([{ text: "ok" }]);
  agent.steer("also keep the old name");
  await agent.run("now rename the function");
  expect(provider.requests[0]!.messages.map((m) => (m.role === "user" ? m.text : m.role))).toEqual(["also keep the old name", "now rename the function"]);
});

test("what was typed before the work was stopped is part of the conversation, so closing it loses nothing", async () => {
  const stop = new AbortController();
  const t = make([{ text: "never heard" }], { hook: () => { t.agent.steer("and the tests too"); stop.abort(); } });
  expect((await t.agent.run("fix it", stop.signal)).status).toBe("aborted");
  expect(t.agent.messages.map((m) => m.role === "user" && m.text)).toEqual(["fix it", "and the tests too"]);
});

test("onStep reports each message and each step that can change something, and rewindTo returns to a message", async () => {
  const cwd = tmp();
  const p = profile();
  const steps: string[] = [];
  const provider = new ScriptedProvider([{ calls: [{ name: "bash", input: { command: "ls" } }] }, { calls: [{ name: "write", input: { path: "a.txt", content: "x" } }] }, { text: "one" }, { text: "two" }]);
  const agent = new Agent({ provider, profile: p, model: "t/x", system: "S", tools: toolsFor(p), cwd, spillDir: join(cwd, ".spill"), onStep: (s) => void steps.push(`${s.kind}@${s.messages}:${s.label}`) });
  await agent.run("first");
  await agent.run("second");
  // The command that only looks is still a step: the harness cannot know what a command will do.
  expect(steps).toEqual(["run@0:first", "tools@2:run ls", "tools@4:write a.txt", "run@6:second"]);
  expect(agent.rewindTo(5)).toBe(false);
  expect(agent.rewindTo(6)).toBe(true);
  expect(agent.messages).toHaveLength(6);
  expect(agent.rewindTo(0)).toBe(true);
  expect(agent.messages).toHaveLength(0);
});

test("the model is asked while the folder is still being recorded, and no tool runs before the record is done", async () => {
  const cwd = tmp();
  const order: string[] = [];
  let recorded!: () => void;
  const record = new Promise<void>((resolve) => (recorded = resolve));
  const provider = new ScriptedProvider([{ calls: [{ name: "write", input: { path: "a.txt", content: "x" } }] }, { text: "done" }], (turn) => {
    order.push(`model ${turn}`);
    // The first answer is back before the record is. The write must wait for it.
    if (turn === 1) setTimeout(() => (order.push("recorded"), recorded()), 30);
  });
  const p = profile();
  const agent = new Agent({
    provider, profile: p, model: "t/x", system: "S", tools: toolsFor(p), cwd, spillDir: join(cwd, ".spill"),
    onStep: (s) => (s.kind === "run" ? record : void order.push("tools")),
    onToolResult: () => order.push(existsSync(join(cwd, "a.txt")) ? "written" : "missing"),
  });
  expect((await agent.run("write it")).status).toBe("done");
  expect(order).toEqual(["model 1", "recorded", "tools", "written", "model 2"]);
});

test("a message typed after the answer, while the folder is still being recorded, is answered in the same run", async () => {
  const cwd = tmp();
  let recorded!: () => void;
  const record = new Promise<void>((resolve) => (recorded = resolve));
  const p = profile();
  const provider = new ScriptedProvider([{ text: "one" }, { text: "two" }], (turn) => {
    if (turn === 1) setTimeout(() => (agent.steer("and again"), recorded()), 30);
  });
  const agent: Agent = new Agent({ provider, profile: p, model: "t/x", system: "S", tools: toolsFor(p), cwd, spillDir: join(cwd, ".spill"), onStep: (s) => (s.kind === "run" ? record : undefined) });
  expect((await agent.run("hello")).status).toBe("done");
  expect(provider.requests).toHaveLength(2);
  expect(provider.requests[1]!.messages.at(-1)).toMatchObject({ role: "user", text: "and again" });
});
