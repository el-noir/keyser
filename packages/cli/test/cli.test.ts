import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ahArgv, childEnv, data, sseServer, tmp } from "../../core/test/helpers.ts";

const AH = ahArgv(join(import.meta.dir, "..", "bin"));
let server: ReturnType<typeof sseServer> | undefined;
afterEach(() => { server?.stop(); server = undefined; });

const call = (id: string, name: string, args: unknown) => [
  data({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }),
  data({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
  data({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 800 } } }),
];
const say = (text: string) => [
  data({ choices: [{ delta: { content: text }, finish_reason: "stop" }] }),
  data({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 20 } }),
];

async function keyser(args: string[], cwd: string, env: Record<string, string> = {}) {
  const proc = Bun.spawn([...AH, ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: childEnv(cwd, env) });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, code };
}

test("keyser run fixes a bug end to end and leaves the trace the rig reads", async () => {
  const cwd = tmp();
  writeFileSync(join(cwd, "paginate.py"), "def pages(n, size):\n    return n // size\n");
  writeFileSync(join(cwd, "check.py"), "from paginate import pages\nassert pages(10, 3) == 4, pages(10, 3)\nprint('ok')\n");
  writeFileSync(join(cwd, "AGENTS.md"), "Run check.py before finishing.\n");
  writeFileSync(join(cwd, "task.txt"), "pages() is off by one when n is not a multiple of size. Fix it.\n");
  server = sseServer([
    call("c1", "read", { path: "paginate.py" }),
    call("c2", "edit", { path: "paginate.py", old: "return n // size", new: "return -(-n // size)" }),
    call("c3", "bash", { command: `${process.platform === "win32" ? "python" : "python3"} check.py` }),
    say("Fixed pages() to round up. check.py passes."),
  ]);
  const traceDir = join(cwd, "trace");
  const r = await keyser(["run", "--prompt-file", "task.txt", "--model", "openai/fake-model", "--trace-dir", traceDir, "--max-turns", "10", "--base-url", server.url], cwd);

  expect(r.stderr).toContain("[done] 4 turns");
  expect(r.code).toBe(0);
  expect(r.stdout).toBe("Fixed pages() to round up. check.py passes.\n");
  expect(readFileSync(join(cwd, "paginate.py"), "utf8")).toContain("-(-n // size)");

  const summary = JSON.parse(readFileSync(join(traceDir, "summary.json"), "utf8"));
  expect(summary).toMatchObject({ model: "openai/fake-model", stop: "done", turns: 4, input_tokens: 4000, output_tokens: 80, cache_read_tokens: 2400, cache_write_tokens: 0, cost_usd: null });
  expect(summary.duration_ms).toBeGreaterThan(0);

  const first = (server.bodies[0]!.messages as { role: string; content: string }[])[1]!;
  expect(first.content).toContain('<project-instructions file="AGENTS.md">');
  expect(first.content).toContain("off by one");
  const toolResults = (server.bodies[3]!.messages as { role: string; content: string }[]).filter((m) => m.role === "tool").map((m) => m.content);
  expect(toolResults).toEqual(["def pages(n, size):\n    return n // size", "Edited paginate.py: 1 replacement, first at line 2.", "ok"]);
  const events = readFileSync(join(traceDir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).type);
  expect(events).toEqual(["session", "user", "model", "tool", "model", "tool", "model", "tool", "model", "gate", "end"]);
}, 30_000);

test("the turn limit is a normal stop: exit 0 with stop max_turns", async () => {
  const cwd = tmp();
  server = sseServer([call("c1", "bash", { command: "true" }), call("c2", "bash", { command: "true" }), call("c3", "bash", { command: "true" })]);
  const r = await keyser(["run", "--prompt", "loop", "--model", "openai/fake", "--trace-dir", join(cwd, "t"), "--max-turns", "2", "--base-url", server.url, "--quiet"], cwd);
  expect(r.code).toBe(0);
  expect(r.stderr).toBe("");
  expect(JSON.parse(readFileSync(join(cwd, "t/summary.json"), "utf8"))).toMatchObject({ stop: "max_turns", turns: 2 });
}, 30_000);

test("harness failures exit non-zero and still write summary.json", async () => {
  const cwd = tmp();
  const noKey = await keyser(["run", "--prompt", "x", "--model", "openai/gpt", "--trace-dir", join(cwd, "a")], cwd);
  expect(noKey.code).not.toBe(0);
  expect(noKey.stderr).toContain("OPENAI_API_KEY is not set");
  expect(JSON.parse(readFileSync(join(cwd, "a/summary.json"), "utf8"))).toMatchObject({ stop: "error", turns: 0 });

  server = sseServer([{ status: 401, body: "bad key" }]);
  const rejected = await keyser(["run", "--prompt", "x", "--model", "openai/gpt", "--trace-dir", join(cwd, "b"), "--base-url", server.url], cwd, { OPENAI_API_KEY: "wrong" });
  expect(rejected.code).toBe(1);
  expect(rejected.stderr).toContain("HTTP 401");
  expect(JSON.parse(readFileSync(join(cwd, "b/summary.json"), "utf8")).stop).toBe("error");

  const usage = await keyser(["run", "--model", "openai/gpt", "--trace-dir", join(cwd, "c"), "--base-url", "http://127.0.0.1:1"], cwd);
  expect(usage.code).toBe(2);
  expect(usage.stderr).toContain("Give the task with --prompt-file or --prompt");
  expect((await keyser(["--help"], cwd)).stdout).toContain("keyser run");
  expect((await keyser(["--version"], cwd)).stdout).toMatch(/^keyser \d+\.\d+\.\d+\n$/);
  const runHelp = await keyser(["run", "--help"], cwd);
  expect(runHelp.code).toBe(0);
  expect(runHelp.stdout).toContain("--sandbox");
}, 30_000);

test("keyser login saves a key that later runs send, and keyser logout removes it", async () => {
  const home = tmp();
  // The key is checked with the provider when it is saved, so groq is pointed at a stand-in that accepts it.
  const keys = Bun.serve({ port: 0, fetch: () => Response.json({ data: [{ id: "some-model" }] }) });
  writeFileSync(join(home, "providers.json"), JSON.stringify({ groq: { wire: "openai", baseUrl: `http://127.0.0.1:${keys.port}`, keyEnv: "GROQ_API_KEY" } }));
  const login = Bun.spawn([...AH, "login", "groq"], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: childEnv(home, { KEYSER_HOME: home }) });
  login.stdin.write("gsk-secret\n");
  login.stdin.end();
  expect(await login.exited).toBe(0);
  expect(await new Response(login.stderr).text()).not.toContain("gsk-secret");
  keys.stop(true);

  const list = await keyser(["providers"], home, { KEYSER_HOME: home });
  expect(list.stdout).toMatch(/groq\s+openai\s+key saved by keyser login/);
  expect(list.stdout).toMatch(/ollama\s+openai\s+no key needed/);
  expect(list.stdout).toMatch(/chatgpt\s+responses\s+not signed in/);
  const unsigned = await keyser(["run", "--prompt", "x", "--model", "chatgpt/gpt-x", "--trace-dir", join(home, "u")], home, { KEYSER_HOME: home });
  expect(unsigned.code).not.toBe(0);
  expect(unsigned.stderr).toContain("Not signed in to ChatGPT. Run `keyser login chatgpt`.");
  expect(list.stdout).toMatch(/openai\s+openai\s+no key \(OPENAI_API_KEY\)/);

  server = sseServer([say("hi")]);
  const run = await keyser(["run", "--prompt", "x", "--model", "groq/some-model", "--trace-dir", join(home, "t"), "--base-url", server.url, "--quiet"], home, { KEYSER_HOME: home });
  expect(run.code).toBe(0);
  expect(server.headers[0]!.get("authorization")).toBe("Bearer gsk-secret");

  expect((await keyser(["logout", "groq"], home, { KEYSER_HOME: home })).code).toBe(0);
  expect((await keyser(["providers"], home, { KEYSER_HOME: home })).stdout).toMatch(/groq\s+openai\s+no key \(GROQ_API_KEY\)/);
  expect((await keyser(["login", "nobody"], home, { KEYSER_HOME: home })).code).toBe(2);
}, 30_000);

test("opening the browser: Windows gets the whole address, not a folder window", async () => {
    const { browserCommand } = await import("../src/commands/accounts.ts");
    const url = "https://auth.example/authorize?client_id=a&state=b&code_challenge=c";
    expect(browserCommand(url, "win32")).toEqual(["rundll32", "url.dll,FileProtocolHandler", url]);
    expect(browserCommand(url, "darwin")).toEqual(["open", url]);
    expect(browserCommand(url, "linux")).toEqual(["xdg-open", url]);
  });
