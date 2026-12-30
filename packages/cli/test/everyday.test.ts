// The small things a person trips over in daily use: mistyped names, wrong keys, and messages that should say what to do next.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ahArgv, childEnv, data, removeDir, tmp } from "../../core/test/helpers.ts";
import { distance, nearCommand, nearFlag } from "../src/main.ts";
import { when } from "@agent-harness/tui/setup/prompt.ts";

const AH = ahArgv(join(import.meta.dir, "..", "bin"));
const stops: (() => void)[] = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); });

/** A stand-in provider that needs a key: "good" is accepted, anything else is refused the way real services refuse. */
function shop() {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      if (req.headers.get("authorization") !== "Bearer good") return Response.json({ error: { message: "Incorrect API key provided" } }, { status: 401 });
      if (req.method === "GET") return Response.json({ data: [{ id: "model-a" }] });
      await req.json();
      return new Response([data({ choices: [{ delta: { content: "All done" }, finish_reason: "stop" }] }), data({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })].join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
  stops.push(() => server.stop(true));
  return `http://127.0.0.1:${server.port}`;
}

function home(url: string) {
  const dir = tmp();
  stops.push(() => removeDir(dir));
  // A port nothing listens on stands in for a local server that is not running.
  writeFileSync(join(dir, "providers.json"), JSON.stringify({ shop: { wire: "openai", baseUrl: url, keyEnv: "SHOP_KEY" }, quiet: { wire: "openai", baseUrl: "http://127.0.0.1:9/v1" } }));
  return dir;
}

async function keyser(args: string[], dir: string, input?: string, env: Record<string, string> = {}) {
  const proc = Bun.spawn([...AH, ...args], { cwd: dir, stdin: input === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe", env: childEnv(dir, { KEYSER_HOME: dir, ...env }) });
  if (input !== undefined && typeof proc.stdin !== "number") {
    proc.stdin!.write(input);
    proc.stdin!.end();
  }
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, code };
}

test("a key the provider refuses is not kept, and a good one is", async () => {
  const dir = home(shop());
  const bad = await keyser(["login", "shop"], dir, "typo\n");
  expect(bad.code).toBe(2);
  expect(bad.stderr).toContain("shop did not accept that key, so it was not saved. It answered: Incorrect API key provided");
  expect(bad.stderr).not.toContain("typo");
  expect(existsSync(join(dir, "auth.json")) ? JSON.parse(readFileSync(join(dir, "auth.json"), "utf8")) : {}).toEqual({});

  const good = await keyser(["login", "shop"], dir, "good\n");
  expect(good.code).toBe(0);
  expect(good.stderr).toContain("Saved the key for shop");
  expect((await keyser(["models", "shop"], dir)).stdout).toBe("shop/model-a\n");

  // Signing out twice says the second time that there was nothing left, instead of claiming to remove a key again.
  expect((await keyser(["logout", "shop"], dir)).stderr).toContain("Removed the saved key for shop.");
  const again = await keyser(["logout", "shop"], dir);
  expect(again.code).toBe(0);
  expect(again.stderr).toContain("keyser has no saved key for shop.");
  expect((await keyser(["logout", "shop"], dir, undefined, { SHOP_KEY: "good" })).stderr).toContain("comes from SHOP_KEY");
}, 30_000);

test("a provider that cannot be reached does not cost the user the key they pasted", async () => {
  const dir = home("http://127.0.0.1:9/v1");
  const saved = await keyser(["login", "shop"], dir, "good\n");
  expect(saved.code).toBe(0);
  expect(JSON.parse(readFileSync(join(dir, "auth.json"), "utf8"))).toEqual({ shop: "good" });
}, 30_000);

test("listing models says what is wrong in words: no key, a refused key, a local server that is not running", async () => {
  const dir = home(shop());
  const noKey = await keyser(["models", "shop"], dir);
  expect(noKey.code).toBe(2);
  expect(noKey.stderr).toContain("shop has no key yet. Save one with: keyser login shop");
  const refused = await keyser(["models", "shop"], dir, undefined, { SHOP_KEY: "old" });
  expect(refused.stderr).toContain("shop rejected the key");
  expect(refused.stderr).toContain("keyser login shop");
  const down = await keyser(["models", "quiet"], dir);
  expect(down.code).toBe(2);
  expect(down.stderr).toContain("Nothing answers at http://127.0.0.1:9/v1. Start quiet on this machine");
}, 30_000);

test("a default model under a provider that does not exist is refused when it is set, not at the next start", async () => {
  const dir = home(shop());
  for (const args of [["model", "shpo/model-a"], ["config", "set", "model", "shpo/model-a"]]) {
    const r = await keyser(args, dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('There is no provider "shpo"');
    expect(r.stderr).toContain("shop");
  }
  expect(existsSync(join(dir, "config.json"))).toBe(false);
  expect((await keyser(["model", "shop/model-a"], dir)).code).toBe(0);
  expect((await keyser(["config", "set", "model", "claude-code/sonnet"], dir)).code).toBe(0);

  // One setting's value alone, for scripts.
  expect(await keyser(["config", "get", "model"], dir)).toMatchObject({ stdout: "claude-code/sonnet\n", code: 0 });
  expect(await keyser(["config", "get", "check"], dir)).toMatchObject({ stdout: "", code: 1 });
  // A check command typed without quotes would lose all but its first word.
  const split = await keyser(["config", "set", "check", "bun", "test"], dir);
  expect(split.code).toBe(2);
  expect(split.stderr).toContain('keyser config set check "bun test"');
}, 30_000);

test("a mistyped command or flag is named, with the one it resembles", async () => {
  expect(distance("modle", "model")).toBe(1);
  expect(distance("doctor", "docter")).toBe(1);
  expect(nearCommand("modle")).toBe("model");
  expect(nearCommand("docter")).toBe("doctor");
  // Plain words, real commands and short words are left alone: they are messages or already right.
  for (const word of ["hello", "model", "rum", "refactor", "continue"]) expect(nearCommand(word)).toBeUndefined();
  expect(nearFlag("--modle")).toBe("--model");
  expect(nearFlag("--aprovals")).toBe("--approvals");
  expect(nearFlag("--zzzzzz")).toBeUndefined();

  const dir = home(shop());
  const command = await keyser(["setpu"], dir);
  expect(command.code).toBe(2);
  expect(command.stderr).toContain('There is no command "setpu". Did you mean `keyser setup`?');
  const flag = await keyser(["--modle", "shop/model-a", "-p", "hi"], dir);
  expect(flag.code).toBe(2);
  expect(flag.stderr).toContain("There is no option --modle. Did you mean --model?");
  expect(flag.stderr).not.toContain("positional");
  const folder = await keyser(["--cwd", join(dir, "nowhere"), "--model", "shop/model-a", "-p", "hi"], dir, undefined, { SHOP_KEY: "good" });
  expect(folder.code).toBe(2);
  expect(folder.stderr).toContain("is not a folder");
}, 30_000);

test("the built-in finish rule puts its message on its own line in the plain output", async () => {
  const dir = home(shop());
  // The stand-in changes nothing, so the rule passes in silence, and the reply's line must still be ended once.
  const r = await keyser(["--gate", "--model", "shop/model-a", "-p", "hi"], dir, undefined, { SHOP_KEY: "good" });
  expect(r.code).toBe(0);
  expect(r.stderr).toContain("All done\n[done]");
}, 30_000);

test("saved times are shown on the user's own clock", () => {
  const d = new Date(2026, 2, 9, 14, 5);
  expect(when(d.toISOString())).toBe("2026-03-09 14:05");
  expect(when("not a time")).toBe("not a time");
});

test("/diff does not run programs named in the folder's own git settings", async () => {
  const { changes } = await import("../src/commands/chat.ts");
  const { spawnSync } = await import("node:child_process");
  const dir = tmp();
  stops.push(() => removeDir(dir));
  const marker = join(dir, "ran.txt").replaceAll("\\", "/");
  const git = (...args: string[]) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q", ".");
  writeFileSync(join(dir, "a.txt"), "one\n");
  git("add", "a.txt");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "first");
  // Settings a hostile folder, or an agent writing inside the project, could leave behind.
  git("config", "core.fsmonitor", `echo ran > "${marker}"; false`);
  git("config", "diff.external", `echo ran > "${marker}"; true`);
  writeFileSync(join(dir, "a.txt"), "two\n");
  const shown = changes(dir);
  expect(shown).toContain("a.txt");
  expect(shown).toContain("1 file changed");
  expect(existsSync(marker)).toBe(false);
}, 30_000);
