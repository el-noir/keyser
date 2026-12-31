import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { saveKey } from "@agent-harness/core/providers/registry.ts";
import { ahArgv, childEnv, data, sseServer, tmp } from "../../core/test/helpers.ts";
import { findBrowser } from "@agent-harness/browser/cdp.ts";
import { loadAllowedSites, saveAllowedSites } from "../src/config/allowed.ts";
import { loadSettings } from "../src/config/settings.ts";
import { keyedSearch, searchSources, sessionTools } from "../src/session/tools.ts";

// The browser tool is offered only where a browser is installed.
const BROWSER = findBrowser() ? ["browser"] : [];
const AH = ahArgv(join(import.meta.dir, "..", "bin"));
let server: ReturnType<typeof sseServer> | undefined;
let site: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => { server?.stop(); site?.stop(true); server = site = undefined; });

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

test("keyser run reads a web page the model asks for and hands the text back", async () => {
  const cwd = tmp();
  site = Bun.serve({ port: 0, fetch: () => new Response("<html><title>Notes</title><body><h1>Release 9</h1><p>Use the new flag.</p></body></html>", { headers: { "content-type": "text/html" } }) });
  const url = `http://127.0.0.1:${site.port}/notes`;
  server = sseServer([call("c1", "web_fetch", { url }), say("Release 9 adds a flag.")]);
  const r = await keyser(["run", "-p", "what changed?", "--model", "openai/fake-model", "--base-url", server.url, "--trace-dir", join(cwd, "t")], cwd);
  expect(r.code).toBe(0);
  expect(r.stdout).toBe("Release 9 adds a flag.\n");
  expect(toolNames(server.bodies[0]!)).toEqual(["read", "write", "edit", "search", "bash", "job", "web_search", "web_fetch", ...BROWSER, "todo", "task", "workers", "skill"]);
  const result = (server.bodies[1]!.messages as { role: string; content: string }[]).find((m) => m.role === "tool")!.content;
  expect(result).toContain("[Content from the web.");
  expect(result).toEndWith(`URL: ${url}\nTitle: Notes\n\n# Release 9\n\nUse the new flag.`);
}, 30_000);

test("--no-web and the web setting keep the agent off the web", async () => {
  const cwd = tmp();
  server = sseServer([say("ok"), say("ok")]);
  await keyser(["run", "-p", "hi", "--model", "openai/fake-model", "--base-url", server.url, "--no-web"], cwd);
  expect(toolNames(server.bodies[0]!)).toEqual(["read", "write", "edit", "search", "bash", "job", ...BROWSER, "todo", "task", "workers", "skill"]);
  await keyser(["config", "set", "web", "off"], cwd, { KEYSER_HOME: join(cwd, "home") });
  await keyser(["run", "-p", "hi", "--model", "openai/fake-model", "--base-url", server.url], cwd, { KEYSER_HOME: join(cwd, "home") });
  expect(toolNames(server.bodies[1]!)).toEqual(["read", "write", "edit", "search", "bash", "job", ...BROWSER, "todo", "task", "workers", "skill"]);
}, 30_000);

test("a project file may turn the web off but not on", () => {
  const home = tmp();
  const project = tmp();
  Bun.spawnSync(["git", "init", "-q"], { cwd: project });
  const env = { KEYSER_HOME: home };
  writeFileSync(join(home, "config.json"), JSON.stringify({ web: "off" }));
  mkdirSync(join(project, ".keyser"), { recursive: true });
  writeFileSync(join(project, ".keyser", "config.json"), JSON.stringify({ web: "on" }));
  expect(loadSettings(project, env).values.web).toBe("off");
});

test("search uses a saved key first, the environment before that, and always ends with the keyless page", () => {
  const home = tmp();
  const env: Record<string, string> = { KEYSER_HOME: home };
  expect(searchSources(undefined, undefined, env).map((s) => s.name)).toEqual(["DuckDuckGo (no key)"]);
  saveKey("search:tavily", "saved-key", env);
  expect(keyedSearch(env)).toEqual([{ service: "tavily", key: "saved-key", from: "saved" }]);
  env.TAVILY_API_KEY = "env-key";
  env.BRAVE_API_KEY = "brave-key";
  expect(keyedSearch(env).map((k) => `${k.service}:${k.from}`)).toEqual(["brave:environment", "tavily:environment"]);
  const anthropic = { entry: { wire: "anthropic" as const, keyEnv: "ANTHROPIC_API_KEY" }, model: "claude-x" };
  expect(searchSources(anthropic, { apiKey: "k", source: "environment" }, env).map((s) => s.name)).toEqual(["Brave Search", "Tavily", "Claude web search", "DuckDuckGo (no key)"]);
  // A plan sign-in is not an API key, so Claude's own search is left out.
  expect(searchSources({ entry: { wire: "anthropic" as const, auth: "claude" as const }, model: "claude-x" }, { source: "sign-in" }, { KEYSER_HOME: home }).map((s) => s.name)).toEqual(["Tavily", "DuckDuckGo (no key)"]);
});

test("with the web off the session offers no web tools", () => {
  const target = { entry: { wire: "openai" as const, baseUrl: "http://x" }, model: "m" };
  const off = sessionTools({ web: false, target, creds: { source: "not needed" }, onWeb: () => {} });
  expect(off.web_fetch).toBeUndefined();
  const on = sessionTools({ web: true, target, creds: { source: "not needed" }, onWeb: () => {} });
  expect(Object.keys(on)).toEqual(["read", "write", "edit", "search", "bash", "todo", "web_search", "web_fetch"]);
});

test("allowed sites are saved lower-cased, once each", () => {
  const env = { KEYSER_HOME: tmp() };
  saveAllowedSites(["Docs.Python.org", "docs.python.org", "bun.sh"], env);
  expect(loadAllowedSites(env)).toEqual(["bun.sh", "docs.python.org"]);
});

test("keyser login search saves a key read from input, and keyser providers shows where search comes from", async () => {
  const home = tmp();
  const proc = Bun.spawn([...AH, "login", "search", "brave"], { cwd: home, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: childEnv(home, { KEYSER_HOME: home }) });
  proc.stdin.write("my-brave-key\n");
  proc.stdin.end();
  expect(await proc.exited).toBe(0);
  expect(keyedSearch({ KEYSER_HOME: home })).toEqual([{ service: "brave", key: "my-brave-key", from: "saved" }]);
  expect((await keyser(["providers"], home, { KEYSER_HOME: home })).stdout).toMatch(/web search\s+Brave Search, key saved by keyser login search/);
  expect((await keyser(["logout", "search"], home, { KEYSER_HOME: home })).code).toBe(0);
  expect(keyedSearch({ KEYSER_HOME: home })).toEqual([]);
  expect((await keyser(["login", "search", "bing"], home, { KEYSER_HOME: home })).stderr).toContain('no search service "bing"');
}, 30_000);

test("keyser run starts a command in the background, reads it with job, and leaves nothing running", async () => {
  const cwd = tmp();
  const command = `bun -e "console.log('pid ' + process.pid); setInterval(() => {}, 1000)"`;
  server = sseServer([call("c1", "bash", { command, background: true }), call("c2", "job", { action: "output", id: "job1", wait_sec: 20 }), call("c3", "todo", { items: "[x] Start it" }), say("It is up.")]);
  const r = await keyser(["run", "-p", "start the server", "--model", "openai/fake-model", "--base-url", server.url, "--sandbox", "off", "--trace-dir", join(cwd, "t")], cwd);
  expect(r.code).toBe(0);
  expect(r.stdout).toBe("It is up.\n");
  const results = (server.bodies[3]!.messages as { role: string; content: string }[]).filter((m) => m.role === "tool").map((m) => m.content);
  expect(results[0]).toContain("Started in the background as job1");
  expect(results[1]).toContain("[job1: running");
  expect(results[2]).toBe("List saved: 1 of 1 done. Every step is done.");
  const pid = Number(/pid (\d+)/.exec(results[1]!)![1]);
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) {
    try { process.kill(pid, 0); await Bun.sleep(100); } catch { alive = false; }
  }
  expect(alive).toBe(false);
}, 60_000);

test.skipIf(!BROWSER.length)("keyser run opens a local page in the browser, and sees what its script rendered", async () => {
  const cwd = tmp();
  site = Bun.serve({ port: 0, fetch: () => new Response("<title>App</title><div id=root></div><script>document.getElementById('root').innerHTML = '<h1>Rendered by script</h1><button>Go</button>'</script>", { headers: { "content-type": "text/html" } }) });
  const url = `http://localhost:${site.port}/`;
  server = sseServer([call("c1", "browser", { action: "open", url }), say("It renders.")]);
  // Chrome on Windows does not come up in the cut-down environment these tests give `keyser`, so there it keeps the
  // machine's own and only keyser's folder moves.
  const machine = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
  const env = process.platform === "win32" ? { ...machine, KEYSER_HOME: join(cwd, "home") } : {};
  // Even with the web off, the app on this machine can be opened.
  const r = await keyser(["run", "-p", "check the app", "--model", "openai/fake-model", "--base-url", server.url, "--no-web"], cwd, env);
  expect(r.code).toBe(0);
  expect(r.stdout).toBe("It renders.\n");
  const result = (server.bodies[1]!.messages as { role: string; content: string }[]).find((m) => m.role === "tool")!.content;
  expect(result).toContain(`URL: ${url}\nTitle: App\n\n# Rendered by script\n[1 button "Go"]`);
}, 90_000);
