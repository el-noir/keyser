// Random sessions: every kind of answer, failure, interruption and typed message, in any order. Whatever happens, a run
// ends, and the conversation stays one that every provider takes. A seed that fails gives the same session each time.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Agent } from "../../src/loop/agent.ts";
import { trouble } from "../../src/providers/errors.ts";
import { toolsFor } from "../../src/tools/index.ts";
import { type CompleteOptions, type Message, type ModelRequest, type ModelResponse, type Provider, ProviderError, type StopReason, type ToolCall, type Trouble } from "../../src/types.ts";
import { profile, removeDir, tmp } from "../helpers.ts";

/** What is wrong with a conversation, in words. */
function wrong(messages: Message[]): string[] {
  return messages.flatMap((m, i) => {
    const [before, next] = [messages[i - 1], messages[i + 1]];
    if (i === 0 && m.role !== "user") return [`it starts with ${m.role}`];
    if (m.role === "user") return m.text.trim() ? [] : [`empty message at ${i}`];
    if (m.role === "tool") return before?.role === "assistant" && m.results.every((r) => r.output) ? [] : [`results at ${i} without calls or without text`];
    if (!m.text.trim() && !m.toolCalls.length && !m.raw) return [`empty answer at ${i}`];
    const ids = m.toolCalls.map((c) => c.id).join();
    return !ids || (next?.role === "tool" && next.results.map((r) => r.id).join() === ids) ? [] : [`calls at ${i} without their results`];
  });
}

async function session(number: number): Promise<string[]> {
  let seed = number * 7919;
  const random = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const pick = <T>(...from: T[]): T => from[Math.floor(random() * from.length)]!;
  const faults: string[] = [];
  const cwd = tmp();
  mkdirSync(join(cwd, "src"));
  writeFileSync(join(cwd, "a.txt"), "one\ntwo\nthree\n");
  const window = pick(undefined, 3000, 8000, 60_000);
  let stop = new AbortController();
  let [asked, typed] = [0, 0];
  let agent: Agent;
  const call = (): Omit<ToolCall, "id"> =>
    pick<Omit<ToolCall, "id">>(
      { name: "read", input: { path: pick("a.txt", "nope.txt", "", "src") } },
      { name: "write", input: { path: pick("b.txt", "src/x/y.txt", "src"), content: pick("x\n", "") } },
      { name: "edit", input: { path: "a.txt", old: pick("two", "zwei", ""), new: pick("2", "two") } },
      { name: "bash", input: { command: pick("echo hi", "exit 3", "echo") } },
      { name: pick("fly", "", "Read"), input: { a: 1 } },
      { name: pick("read", "bash", "edit"), input: pick<Record<string, unknown>>({}, { path: 5 }, { command: ["ls"] }, { __invalid_json: '{"path": "a' }) },
    );
  const provider: Provider = {
    async complete(req: ModelRequest, opts: CompleteOptions): Promise<ModelResponse> {
      const n = ++asked;
      faults.push(...wrong(req.messages).map((w) => `request ${n}: ${w}`));
      if (random() < 0.06) setTimeout(() => stop.abort(), pick(0, 2, 5));
      if (random() < 0.12) agent.steer(`typed ${++typed}`);
      await Bun.sleep(pick(0, 0, 3));
      const usage = { input: pick(100, 2000, 7000, 50_000), output: 10, cacheRead: 0, cacheWrite: 0 };
      const answer = (text: string, toolCalls: ToolCall[], stopped: StopReason): ModelResponse => ({ message: { role: "assistant", text, toolCalls }, stop: stopped, usage, model: "m" });
      const r = random();
      if (/hand-over notes/.test(req.system)) {
        if (r < 0.15) throw new ProviderError(pick("prompt is too long", "no"), { status: 400 });
        return answer(r < 0.3 ? "" : "Notes: ".padEnd(60, "n"), [], "end");
      }
      if (random() < 0.3) opts.onText?.("partial ");
      if (r < 0.06) throw trouble(pick<Trouble>("network", "busy", "limit", "damaged", "server"), "lost");
      if (r < 0.08) throw new ProviderError(pick("context length exceeded", "bad request"), { status: 400 });
      if (r < 0.09) throw new TypeError("a fault in the provider's own code");
      const calls = random() < 0.7 ? Array.from({ length: pick(1, 1, 2, 3) }, (_, i) => ({ id: `c${n}_${i}`, ...call() })) : [];
      const usual: StopReason = calls.length ? "tool_use" : "end";
      return answer(calls.length ? pick("", "working on it") : pick("done", "done", " ", ""), calls, pick(usual, usual, usual, usual, "max_tokens", random() < 0.3 ? "refusal" : usual));
    },
  };
  const open = (messages: Message[]) => {
    const p = profile({ ...(window ? { contextWindow: window } : {}), bashTimeoutSec: 5 });
    const approve = async () => {
      if (random() < 0.05) stop.abort();
      return random() < 0.85 ? true : "No.";
    };
    const made = new Agent({ provider, profile: p, model: "m", system: "S", tools: toolsFor(p), cwd, spillDir: join(cwd, ".out"), patienceSeconds: 1, onStep: () => Bun.sleep(pick(0, 2)), approve });
    made.messages.push(...messages);
    return made;
  };
  agent = open([]);
  for (let run = 0; run < 4; run++) {
    stop = new AbortController();
    const result = await Promise.race([agent.run(`request ${run}`, stop.signal, run ? undefined : { rules: "RULES", files: "FILES" }), Bun.sleep(20_000)]);
    if (!result) return [...faults, `run ${run} never ended`];
    faults.push(...wrong(agent.messages).map((w) => `after run ${run}: ${w}`));
    const words = agent.messages.flatMap((m) => (m.role === "user" ? [m.text] : [])).join("\n");
    for (const kept of ["RULES", `request ${run}`]) if (!words.includes(kept)) faults.push(`after run ${run}: "${kept}" is gone`);
    if (random() < 0.2) await agent.compact();
    // Closed and opened again.
    if (random() < 0.3) agent = open(JSON.parse(JSON.stringify(agent.messages)) as Message[]);
  }
  removeDir(cwd);
  return faults;
}

test("whatever a model, a network and a person do in any order, every run ends and the conversation stays whole", async () => {
  process.env.KEYSER_BACKOFF_MS = "1";
  try {
    for (const batch of [0, 1, 2, 3]) {
      const seeds = Array.from({ length: 10 }, (_, i) => batch * 10 + i + 1);
      const found = await Promise.all(seeds.map(async (seed) => (await session(seed)).map((fault) => `session ${seed}: ${fault}`)));
      expect(found.flat()).toEqual([]);
    }
  } finally {
    delete process.env.KEYSER_BACKOFF_MS;
  }
}, 120_000);
