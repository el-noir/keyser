import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nullTrace } from "@agent-harness/core/trace.ts";
import type { ToolResult } from "@agent-harness/core/types.ts";
import { mkdirSync } from "node:fs";
import { delimiter } from "node:path";
import { ClaudeCodeAgent, NOT_SIGNED_IN, PERMISSION_MODE, claudeCodeStatus, findClaude, installCommand, isClaudeCode, launch, mapTool } from "../src/providers/claudecode.ts";
import { accounts } from "../src/commands/accounts.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "keyser-cc-"));

/**
 * A stand-in for the `claude` program: it records how it was started and prints the events a real run prints.
 * It proves keyser's side of the conversation, not Claude Code's.
 */
function standIn(dir: string, behaviour: "ok" | "signed-out" | "slow" = "ok"): string {
  const path = join(dir, "claude");
  writeFileSync(path, `#!/usr/bin/env bun
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("9.9.9 (stand-in)"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: ${behaviour !== "signed-out"}, authMethod: "none" })); process.exit(${behaviour === "signed-out" ? 1 : 0}); }
const prompt = await Bun.stdin.text();
appendFileSync(${JSON.stringify(join(dir, "calls.jsonl"))}, JSON.stringify({ args, prompt, env: Object.keys(process.env).filter((k) => /ANTHROPIC|CLAUDE/.test(k)) }) + "\\n");
const out = (o) => console.log(JSON.stringify(o));
// The next two are what Claude Code 2.1.358 printed when run for real, signed out and with a conversation id it did not know.
if (${JSON.stringify(behaviour)} === "signed-out") {
  out({ type: "assistant", message: { content: [{ type: "text", text: "Not logged in · Please run /login" }] }, parent_tool_use_id: null, session_id: "s-0", error: "authentication_failed", is_api_error_message: true, api_error: "no_credential" });
  out({ type: "result", subtype: "success", is_error: true, num_turns: 1, api_error: "no_credential", result: "Not logged in · Please run /login", session_id: "s-0", permission_denials: [] });
  process.exit(1);
}
if (args.includes("--resume") && args[args.indexOf("--resume") + 1] === "gone") {
  console.error("No conversation found with session ID: gone");
  out({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, session_id: "gone", total_cost_usd: 0, usage: {} });
  process.exit(1);
}
out({ type: "system", subtype: "init", session_id: "s-1", model: "stand-in" });
out({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "t1", name: "Edit", input: { file_path: "a.ts", old_string: "one", new_string: "two" } }] } });
out({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "edited" }] }] } });
out({ type: "assistant", parent_tool_use_id: "t9", message: { content: [{ type: "text", text: "inside a subagent" }] } });
if (${JSON.stringify(behaviour)} === "slow") await Bun.sleep(30000);
for (const text of ["All ", "done."]) out({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
out({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "All done." }] } });
out({ type: "result", subtype: "success", is_error: false, result: "All done.", session_id: "s-1", num_turns: 2, total_cost_usd: 0.0123, usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 5 } });
`);
  chmodSync(path, 0o755);
  return path;
}

const calls = (dir: string) => readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; prompt: string });

function withBin<T>(bin: string, home: string, run: () => Promise<T>): Promise<T> {
  const before = { bin: process.env.KEYSER_CLAUDE_BIN, home: process.env.KEYSER_HOME };
  process.env.KEYSER_CLAUDE_BIN = bin;
  process.env.KEYSER_HOME = home;
  return run().finally(() => {
    if (before.bin === undefined) delete process.env.KEYSER_CLAUDE_BIN; else process.env.KEYSER_CLAUDE_BIN = before.bin;
    if (before.home === undefined) delete process.env.KEYSER_HOME; else process.env.KEYSER_HOME = before.home;
  });
}

const posix = process.platform !== "win32";

test("the model name and the tool names map across", () => {
  expect(isClaudeCode("claude-code/sonnet")).toBe(true);
  expect(isClaudeCode("anthropic/claude-sonnet-5")).toBe(false);
  expect(mapTool("Edit", { file_path: "a.ts", old_string: "x", new_string: "y" })).toEqual(["edit", { path: "a.ts", old: "x", new: "y" }]);
  expect(mapTool("Bash", { command: "ls" })).toEqual(["bash", { command: "ls" }]);
  expect(mapTool("WebFetch", { url: "u" })).toEqual(["WebFetch", { url: "u" }]);
  expect(PERMISSION_MODE).toEqual({ ask: "default", "auto-edit": "acceptEdits", "full-auto": "bypassPermissions" });
});

test.if(posix)("a run starts the program as published, shows its work, and continues the same conversation next time", async () => {
  const dir = tmp();
  const home = tmp();
  await withBin(standIn(dir), home, async () => {
    expect(claudeCodeStatus()).toMatchObject({ installed: true, signedIn: true });
    const seen: string[] = [];
    const results: ToolResult[] = [];
    const make = () => new ClaudeCodeAgent({
      model: "claude-code/sonnet", cwd: dir, trace: nullTrace, sessionKey: "keyser-session-1", mode: () => "auto-edit", allowed: () => ["git status"],
      onText: (t) => seen.push(t), onToolCall: (name, input) => seen.push(`[${name} ${String(input.path)}]`), onToolResult: (r) => results.push(r),
    });
    const agent = make();
    agent.steer("typed while it worked");
    const result = await agent.run("fix it");
    expect(result).toMatchObject({ status: "done", text: "All done." });
    // Streamed text is shown once, and a subagent's words are not shown as the agent's own.
    expect(seen).toEqual(["[edit a.ts]", "All ", "done."]);
    expect(results).toEqual([{ id: "t1", name: "edit", output: "edited", isError: false }]);
    expect(result.summary).toMatchObject({ model: "claude-code/sonnet", stop: "done", turns: 2, input_tokens: 155, output_tokens: 20, cost_usd: 0.0123 });
    expect(agent.messages.map((m) => m.role)).toEqual(["user", "assistant"]);

    const first = calls(dir)[0]!;
    expect(first.prompt).toBe("typed while it worked\n\nfix it");
    expect(first.args).toEqual(["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", "acceptEdits", "--model", "sonnet", "--allowedTools", "Bash(git status *)"]);
    // Never the mode that skips the user's own sign-in, and nothing that names a credential.
    expect(first.args).not.toContain("--bare");
    expect(first.args.join(" ")).not.toMatch(/token|key|oauth/i);

    // A later keyser session with the same id resumes the same Claude Code conversation.
    await make().run("and the tests");
    expect(calls(dir)[1]!.args).toContain("--resume");
    expect(calls(dir)[1]!.args[calls(dir)[1]!.args.indexOf("--resume") + 1]).toBe("s-1");
    // Only conversation ids are kept, never a login.
    expect(JSON.parse(readFileSync(join(home, "claude-code-sessions.json"), "utf8"))).toEqual({ "keyser-session-1": "s-1" });
  });
});

test.if(posix)("a signed-out program gives an error that sends the user to Claude Code's own sign-in", async () => {
  const dir = tmp();
  await withBin(standIn(dir, "signed-out"), tmp(), async () => {
    expect(claudeCodeStatus()).toMatchObject({ installed: true, signedIn: false });
    const result = await new ClaudeCodeAgent({ model: "claude-code/default", cwd: dir, trace: nullTrace, mode: () => "ask", allowed: () => [] }).run("hi");
    expect(result.status).toBe("error");
    expect(result.error).toBe(NOT_SIGNED_IN);
    expect(result.error).toContain("keyser login claude");
    // Claude Code's own "Not logged in" line is not shown as if the model had said it.
    expect(result.text).toBe("");
    expect(calls(dir)[0]!.args).not.toContain("--model");
    // A run that never reached the model leaves nothing to resume.
    expect(existsSync(join(process.env.KEYSER_HOME!, "claude-code-sessions.json"))).toBe(false);
  });
});

test.if(posix)("interrupting stops the program and keeps the session usable; a missing program says how to get it", async () => {
  const dir = tmp();
  await withBin(standIn(dir, "slow"), tmp(), async () => {
    const stop = new AbortController();
    const agent = new ClaudeCodeAgent({ model: "claude-code/default", cwd: dir, trace: nullTrace, mode: () => "ask", allowed: () => [] });
    setTimeout(() => stop.abort(), 1500);
    const result = await agent.run("long task", stop.signal);
    expect(result.status).toBe("aborted");
    expect(result.error).toBeUndefined();
  });
  await withBin(join(dir, "no-such-program"), tmp(), async () => {
    expect(claudeCodeStatus().installed).toBe(false);
    const result = await new ClaudeCodeAgent({ model: "claude-code/default", cwd: dir, trace: nullTrace, mode: () => "ask", allowed: () => [] }).run("hi");
    expect(result.status).toBe("error");
    expect(result.error).toContain("not installed");
    expect(existsSync(join(dir, "calls.jsonl"))).toBe(true);
  });
}, 20_000);

test.if(posix)("a conversation Claude Code no longer has is replaced by a new one, once", async () => {
  const dir = tmp();
  const home = tmp();
  writeFileSync(join(home, "claude-code-sessions.json"), JSON.stringify({ "keyser-1": "gone" }));
  await withBin(standIn(dir), home, async () => {
    const result = await new ClaudeCodeAgent({ model: "claude-code/default", cwd: dir, trace: nullTrace, sessionKey: "keyser-1", mode: () => "ask", allowed: () => [] }).run("carry on");
    expect(result).toMatchObject({ status: "done", text: "All done." });
    expect(calls(dir).map((c) => c.args.includes("--resume"))).toEqual([true, false]);
    expect(calls(dir)[1]!.prompt).toBe("carry on");
    expect(JSON.parse(readFileSync(join(home, "claude-code-sessions.json"), "utf8"))).toEqual({ "keyser-1": "s-1" });
  });
});

test("the program is found on the PATH or where Anthropic's installer puts it, and a .cmd goes through the shell", () => {
  const home = tmp();
  const name = process.platform === "win32" ? "claude.exe" : "claude";
  expect(findClaude({ PATH: tmp(), HOME: home, USERPROFILE: home })).toBeUndefined();
  // A terminal opened before the install does not have this folder on its PATH yet.
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  writeFileSync(join(home, ".local", "bin", name), "");
  expect(findClaude({ PATH: tmp(), HOME: home, USERPROFILE: home })).toBe(join(home, ".local", "bin", name));
  const onPath = tmp();
  writeFileSync(join(onPath, name), "");
  expect(findClaude({ PATH: [tmp(), onPath].join(delimiter), HOME: home, USERPROFILE: home })).toBe(join(onPath, name));
  expect(findClaude({ KEYSER_CLAUDE_BIN: join(onPath, "nothing-here"), PATH: onPath, HOME: home })).toBeUndefined();

  expect(launch("C:\\Users\\me\\.local\\bin\\claude.exe", ["-p", "Bash(git status *)"])).toEqual({ command: "C:\\Users\\me\\.local\\bin\\claude.exe", args: ["-p", "Bash(git status *)"], shell: false });
  expect(launch("C:\\Program Files\\nodejs\\claude.cmd", ["-p", "--allowedTools", "Bash(git status *)"])).toEqual({ command: '"C:\\Program Files\\nodejs\\claude.cmd" -p --allowedTools "Bash(git status *)"', args: [], shell: true });
  expect(installCommand().shown).toContain(process.platform === "win32" ? "https://claude.ai/install.ps1" : "https://claude.ai/install.sh");
});

test.if(posix)("keyser login claude-code: missing program shows the install command and installs nothing unasked; signed in says so", async () => {
  const dir = tmp();
  const written: string[] = [];
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => { written.push(String(chunk)); return true; }) as typeof process.stderr.write;
  try {
    await withBin(join(dir, "no-such-program"), tmp(), async () => {
      expect(await accounts("login", "claude-code")).toBe(1);
    });
    expect(written.join("")).toContain("curl -fsSL https://claude.ai/install.sh | bash");
    expect(written.join("")).toContain("not fully clear");
    written.length = 0;
    await withBin(standIn(dir), tmp(), async () => {
      expect(await accounts("login", "claude-code")).toBe(0);
    });
    expect(written.join("")).toContain("Claude Code is signed in");
  } finally {
    process.stderr.write = write;
  }
});
