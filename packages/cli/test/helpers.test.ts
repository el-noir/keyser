import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { HELPER_BRIEF } from "@agent-harness/tools/task.ts";
import { ahArgv, childEnv, data, sseServer, tmp } from "../../core/test/helpers.ts";

const AH = ahArgv(join(import.meta.dir, "..", "bin"));
const LSP_FIXTURE = join(import.meta.dir, "..", "..", "lsp", "test", "fixtures", "lsp-server.ts");
let server: ReturnType<typeof sseServer> | undefined;
afterEach(() => { server?.stop(); server = undefined; });

const call = (id: string, name: string, args: unknown) => [
  data({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }),
  data({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
  data({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } }),
];
const say = (text: string) => [data({ choices: [{ delta: { content: text }, finish_reason: "stop" }] }), data({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })];
async function keyser(args: string[], cwd: string, env: Record<string, string> = {}) {
  const proc = Bun.spawn([...AH, ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: childEnv(cwd, env) });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, code };
}
type Body = { tools: { function: { name: string } }[]; messages: { role: string; content: string }[] };
const toolNames = (body: unknown) => (body as Body).tools.map((t) => t.function.name);
const toolResults = (body: unknown) => (body as Body).messages.filter((m) => m.role === "tool").map((m) => m.content);

test("keyser run hands a question to a helper with its own conversation and read-only tools, and counts what it spent", async () => {
  const cwd = tmp();
  writeFileSync(join(cwd, "notes.txt"), "The gate is in gate.ts\n");
  const question = "Find which file defines the completion gate and report its path.";
  // In order: the agent asks for a helper, the helper reads a file, the helper answers, the agent answers.
  server = sseServer([call("c1", "task", { description: "Find the gate", prompt: question }), call("h1", "read", { path: "notes.txt" }), say("It is in gate.ts."), say("The gate is in gate.ts.")]);
  const trace = join(cwd, "t");
  const r = await keyser(["run", "-p", "where is the gate?", "--model", "openai/fake-model", "--base-url", server.url, "--no-web", "--trace-dir", trace], cwd);
  expect(r.code).toBe(0);
  expect(r.stdout).toBe("The gate is in gate.ts.\n");
  expect(toolNames(server.bodies[0])).toContain("task");
  // The helper starts empty, is told what it is, and can only look.
  const helper = server.bodies[1] as Body;
  expect(toolNames(helper)).toEqual(["read", "search", "skill"]);
  expect(helper.messages.filter((m) => m.role === "user").map((m) => m.content)).toEqual([HELPER_BRIEF + question]);
  expect(toolResults(server.bodies[2])[0]).toContain("The gate is in gate.ts");
  // Only the helper's findings reach the main conversation.
  expect(toolResults(server.bodies[3])).toEqual(["It is in gate.ts."]);
  // Four model calls were made in all, two of them by the helper, and the totals cover all four.
  const summary = JSON.parse(readFileSync(join(trace, "summary.json"), "utf8")) as { turns: number; input_tokens: number; output_tokens: number };
  expect(summary).toMatchObject({ turns: 2, input_tokens: 40, output_tokens: 8 });
  expect(JSON.parse(readFileSync(join(trace, "helpers", "1", "summary.json"), "utf8"))).toMatchObject({ stop: "done", turns: 2, input_tokens: 20 });
}, 60_000);

test("with a language server for the project's language, an edit comes back with the error it left; lsp off removes it", async () => {
  const cwd = tmp();
  Bun.spawnSync(["git", "init", "-q"], { cwd });
  writeFileSync(join(cwd, "go.mod"), "module example\n");
  writeFileSync(join(cwd, "main.go"), "def start\nok\n");
  // A stand-in for gopls on the PATH.
  const bin = join(cwd, "bin");
  mkdirSync(bin);
  if (process.platform === "win32") writeFileSync(join(bin, "gopls.cmd"), `@echo off\r\nbun "${LSP_FIXTURE}" --pull\r\n`);
  else {
    writeFileSync(join(bin, "gopls"), `#!/bin/sh\nexec bun "${LSP_FIXTURE}" --pull\n`);
    chmodSync(join(bin, "gopls"), 0o755);
  }
  const pathKey = process.platform === "win32" && process.env.Path !== undefined ? "Path" : "PATH";
  const env = { KEYSER_HOME: join(cwd, "home"), [pathKey]: `${bin}${delimiter}${process.env[pathKey] ?? ""}` };
  const edit = () => call("c1", "edit", { path: "main.go", old: "ok", new: "BUG" });
  server = sseServer([edit(), call("c2", "lsp", { action: "definition", path: "main.go", symbol: "start" }), say("Broken."), say("No lsp.")]);
  const base = ["run", "--model", "openai/fake-model", "--base-url", server.url, "--no-web", "--no-gate", "--sandbox", "off"];
  // Nothing holds the server and nobody can be asked, so it runs only once the user has said yes.
  await keyser(["config", "set", "lsp", "on"], cwd, env);
  const r = await keyser([...base, "-p", "break it"], cwd, env);
  expect(r.code).toBe(0);
  expect(toolNames(server.bodies[0])).toContain("lsp");
  expect(toolResults(server.bodies[1])[0]).toBe("Edited main.go: 1 replacement, first at line 2.\n\nThe language server reports 1 error in this file now:\nline 2: error: BUG is not allowed here");
  expect(toolResults(server.bodies[2])[1]).toBe("1 definition:\nmain.go:1: def start");

  await keyser(["config", "set", "lsp", "off"], cwd, env);
  await keyser([...base, "-p", "again"], cwd, env);
  expect(toolNames(server.bodies[3])).not.toContain("lsp");
}, 60_000);

test("the finish check is on by default, and a setting or a flag turns it off", async () => {
  const cwd = tmp();
  let n = 0;
  // New content each time: writing what is already there changes nothing, and then there is nothing to prove.
  const script = () => [call("w1", "write", { path: "a.txt", content: `${++n}\n` }), say("Done."), say("Still done.")];
  const args = ["run", "-p", "write a.txt", "--model", "openai/fake-model", "--base-url", "", "--no-web", "--sandbox", "off"];
  const run = (extra: string[] = [], env: Record<string, string> = {}) => keyser(args.map((a, i) => (args[i - 1] === "--base-url" ? server!.url : a)).concat(extra), cwd, { KEYSER_HOME: join(cwd, "home"), ...env });

  server = sseServer(script());
  const on = await run();
  expect(on.code).toBe(0);
  // The agent stopped after a change with nothing run, so it was sent back once: three requests, not two.
  expect(server.bodies.length).toBe(3);
  expect(on.stdout).toBe("Still done.\n");
  server.stop();

  server = sseServer(script());
  expect((await run(["--no-gate"])).stdout).toBe("Done.\n");
  expect(server.bodies.length).toBe(2);
  server.stop();

  mkdirSync(join(cwd, ".keyser"), { recursive: true });
  // A project file may not switch the check off.
  writeFileSync(join(cwd, ".keyser", "config.json"), JSON.stringify({ gate: "off" }));
  server = sseServer(script());
  await run();
  expect(server.bodies.length).toBe(3);
  server.stop();

  writeFileSync(join(cwd, ".keyser", "config.json"), "{}");
  server = sseServer(script());
  const set = await keyser(["config", "set", "gate", "off"], cwd, { KEYSER_HOME: join(cwd, "home") });
  expect(set.code).toBe(0);
  expect((await run()).stdout).toBe("Done.\n");
  expect(server.bodies.length).toBe(2);
}, 60_000);
