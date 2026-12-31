import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findBrowser } from "@agent-harness/browser/cdp.ts";
import { ahArgv, childEnv, data, sseServer, tmp } from "../../core/test/helpers.ts";
import { loadMcpConfig, projectMcpFile, trust } from "../src/config/mcp.ts";

const BROWSER = findBrowser() ? ["browser"] : [];
const AH = ahArgv(join(import.meta.dir, "..", "bin"));
const SERVER = join(import.meta.dir, "..", "..", "mcp", "test", "fixtures", "mcp-server.ts");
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
const toolNames = (body: Record<string, unknown>) => (body.tools as { function: { name: string } }[]).map((t) => t.function.name);
const project = () => {
  const cwd = tmp();
  Bun.spawnSync(["git", "init", "-q"], { cwd });
  return cwd;
};

test("keyser mcp adds a server, lists it with its tools, and removes it", async () => {
  const cwd = project();
  const env = { KEYSER_HOME: join(cwd, "home") };
  expect((await keyser(["mcp"], cwd, env)).stdout).toContain("No MCP servers yet.");
  const added = await keyser(["mcp", "add", "tracker", "--", "bun", SERVER, "--project"], cwd, env);
  expect(added.stdout).toContain(`Added tracker in ${join(cwd, "home", "mcp.json")}`);
  expect(JSON.parse(readFileSync(join(cwd, "home", "mcp.json"), "utf8"))).toEqual({ mcpServers: { tracker: { command: "bun", args: [SERVER, "--project"] } } });
  await keyser(["mcp", "add", "words", "https://mcp.example.test/mcp", "--header", "Authorization:Bearer ${WORDS}"], cwd, env);
  expect(loadMcpConfig(cwd, env).servers.words).toEqual({ url: "https://mcp.example.test/mcp", headers: { Authorization: "Bearer ${WORDS}" } });
  await keyser(["mcp", "remove", "words"], cwd, env);
  const listed = await keyser(["mcp", "list"], cwd, env);
  expect(listed.code).toBe(0);
  expect(listed.stdout).toContain("tracker: 4 tools\n");
  expect(listed.stdout).toContain("create_issue, list_issues, logo, whoami");
  expect((await keyser(["mcp", "remove", "nope"], cwd, env)).stderr).toContain('There is no server "nope"');
  expect((await keyser(["doctor", "--help"], cwd, env)).stdout).toContain("keyser mcp ");
}, 60_000);

test("a project's servers stay off until the user trusts the file, and again after it changes", async () => {
  const cwd = project();
  const env = { KEYSER_HOME: join(cwd, "home") };
  const file = projectMcpFile(cwd);
  mkdirSync(join(cwd, ".keyser"), { recursive: true });
  writeFileSync(file, JSON.stringify({ mcpServers: { tracker: { command: "bun", args: [SERVER] }, "bad name": { command: "x" } } }));
  const before = loadMcpConfig(cwd, env);
  expect(before.servers).toEqual({});
  expect(before.untrusted).toBe(file);
  expect(before.notes.join("\n")).toContain("keyser mcp trust");
  expect(before.notes.join("\n")).toContain("skipped bad name");
  const trusted = await keyser(["mcp", "trust"], cwd, env);
  expect(trusted.stdout).toContain(`tracker: bun ${SERVER}`);
  expect(Object.keys(loadMcpConfig(cwd, env).servers)).toEqual(["tracker"]);
  // The user's own entry wins over a project's of the same name.
  mkdirSync(join(cwd, "home"), { recursive: true });
  writeFileSync(join(cwd, "home", "mcp.json"), JSON.stringify({ mcpServers: { tracker: { command: "mine" } } }));
  expect(loadMcpConfig(cwd, env).servers.tracker).toEqual({ command: "mine", args: [] });
  writeFileSync(file, JSON.stringify({ mcpServers: { tracker: { command: "something-else" } } }));
  expect(loadMcpConfig(cwd, env).untrusted).toBe(file);
  trust(file, env);
  expect(loadMcpConfig(cwd, env).untrusted).toBeUndefined();
}, 60_000);

test("keyser run finds an outside tool, runs it, and loads a skill; without servers the outside-tool tools are not offered", async () => {
  const cwd = project();
  const env = { KEYSER_HOME: join(cwd, "home") };
  server = sseServer([say("ok"), call("c1", "tool_search", { query: "create issue" }), call("c2", "tool_call", { name: "tracker__create_issue", args: '{"title":"Crash"}' }), call("c3", "skill", { name: "triage" }), say("Filed.")]);
  const base = ["run", "--model", "openai/fake-model", "--base-url", server.url, "--no-web"];
  await keyser([...base, "-p", "hi"], cwd, env);
  expect(toolNames(server.bodies[0]!)).toEqual(["read", "write", "edit", "search", "bash", "job", ...BROWSER, "todo", "task", "workers", "skill"]);

  await keyser(["mcp", "add", "tracker", "--", "bun", SERVER], cwd, env);
  mkdirSync(join(cwd, ".keyser", "skills", "triage"), { recursive: true });
  writeFileSync(join(cwd, ".keyser", "skills", "triage", "SKILL.md"), "---\nname: triage\ndescription: How to file a bug here\n---\nAlways add the label needs-triage.");
  expect((await keyser(["skills"], cwd, env)).stdout).toContain("triage: How to file a bug here");
  const r = await keyser([...base, "-p", "file the crash"], cwd, env);
  expect(r.code).toBe(0);
  expect(r.stdout).toBe("Filed.\n");
  expect(toolNames(server.bodies[1]!)).toEqual(["read", "write", "edit", "search", "bash", "job", ...BROWSER, "todo", "task", "workers", "skill", "tool_search", "tool_call"]);
  // Nothing about the server's own tools is in the prefix.
  expect(JSON.stringify(server.bodies[1]!.tools)).not.toContain("list_issues");
  const results = (server.bodies[4]!.messages as { role: string; content: string }[]).filter((m) => m.role === "tool").map((m) => m.content);
  expect(results[0]).toContain("## tracker__create_issue");
  expect(results[1]).toEndWith("Created issue 7: Crash");
  expect(results[2]).toContain("Always add the label needs-triage.");
}, 60_000);
