// The protocol the desktop app speaks, against the real program and a stand-in model.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PastChat, ProviderRow } from "../../packages/protocol/src/messages.ts";
import { app } from "../support/app.ts";
import { desk } from "../support/keyser.ts";
import { task } from "../support/standin.ts";

let d: ReturnType<typeof desk>;
/** The project folder by its real name, which is what the app opens. */
let folder: string;
beforeEach(() => {
  d = desk();
  folder = realpathSync.native(d.project);
});
afterEach(() => d.close());
const SLOW = 40_000;
const args = () => ["chat", "--cwd", folder, "--model", "lab/small", "--sandbox", "off", "--no-gate"];
/** What a refused call said. Bun's own `rejects` stops reading the program's output on Windows while it waits. */
const refusal = (call: Promise<unknown>) => call.then(() => "It was not refused.", (e: Error) => e.message);
const text = (name: string) => readFileSync(join(d.project, name), "utf8");

test("a change is asked about, made, shown with its receipt, and taken back", async () => {
  d.file("price.js", "export const total = (p, q) => p;\n");
  d.file("AGENTS.md", "Always be brief.\n");
  const a = app(d, [...args(), "--approvals", "ask"]);
  const ready = await a.next("ready");
  expect(ready.state).toMatchObject({ model: "lab/small", mode: "ask", sandboxed: false });
  expect(ready.items).toEqual([]);

  await a.call("send", { text: task("fix the total", [{ name: "edit", input: { path: "price.js", old: "=> p;", new: "=> p * q;" } }, "Fixed."]) });
  const ask = await a.asked();
  expect(ask).toMatchObject({ kind: "change", body: "price.js", canStopAsking: true });
  expect(ask.diff).toEqual([{ sign: "-", text: "=> p;" }, { sign: "+", text: "=> p * q;" }]);
  expect(text("price.js")).toContain("=> p;");
  expect(await refusal(a.call("undo"))).toContain("Stop the agent first");
  await a.call("answer", { id: ask.id, answer: { choice: "yes" } });
  expect((await a.next("idle")).status).toBe("done");
  expect(text("price.js")).toContain("p * q");
  expect(a.events.some((e) => e.type === "step" && e.step.state === "ok" && e.step.path === "price.js")).toBe(true);
  expect(a.items().find((i) => i.kind === "receipt")).toMatchObject({ receipt: { files: [{ path: "price.js", status: "changed" }] } });
  // The app is told what is going on before there is anything to show, so it never sits silent.
  const doing = a.events.flatMap((e) => (e.type === "activity" ? [e.text] : []));
  expect(doing.slice(0, 2)).toEqual(["Waiting for the model", "Writing a change"]);

  const undone = await a.call<{ lines: string[] }>("undo");
  expect(undone.lines.join()).toContain("price.js");
  expect(text("price.js")).toContain("=> p;");
  await a.close();

  // Opened again, the conversation shows what was typed and not what keyser put around it.
  const chats = app(d, ["account"]);
  const [past] = await chats.call<PastChat[]>("chats", { folder });
  expect(past!.title).toBe("fix the total");
  await chats.close();
  const b = app(d, [...args(), "--session", past!.id]);
  const again = await b.next("ready");
  const said = again.items.filter((i) => i.kind === "user");
  expect(said).toHaveLength(1);
  expect(said[0]!.kind === "user" && said[0]!.text.startsWith("fix the total")).toBe(true);
  expect(again.items.some((i) => i.kind === "step" && i.step.state === "ok")).toBe(true);
  await b.close();
}, SLOW);

test("a command waits for a yes, an answer that was not offered is a no, and stop closes the question", async () => {
  const a = app(d, args());
  await a.next("ready");
  const chained = "echo one > one.txt && echo two > two.txt";
  await a.call("send", { text: task("run it", [{ name: "bash", input: { command: chained } }, "Skipped."]) });
  const first = await a.asked();
  // A chained command cannot be remembered, so nothing is offered and nothing is kept.
  expect(first.kind).toBe("command");
  expect(first.remember).toBeUndefined();
  await a.call("answer", { id: first.id, answer: { choice: "remember" } });
  await a.next("idle");
  expect(existsSync(join(d.project, "one.txt"))).toBe(false);

  await a.call("send", { text: task("again", [{ name: "bash", input: { command: "echo hi" } }, "Never said."]) });
  const second = await a.asked();
  expect(second.remember).toBe("echo hi");
  await a.call("stop");
  expect((await a.next("asked")).id).toBe(second.id);
  expect((await a.next("idle")).status).toBe("aborted");
  expect(await refusal(a.call("answer", { id: second.id, answer: { choice: "yes" } }))).toContain("no longer open");
  await a.close();
}, SLOW);

test("what the person allowed is not asked again: a chain of commands, and the mode in the next chat", async () => {
  const a = app(d, args());
  expect((await a.next("ready")).state.mode).toBe("auto-edit");
  const chained = "cd . && echo one";
  await a.call("send", { text: task("run it", [{ name: "bash", input: { command: chained } }, "Ran."]) });
  const first = await a.asked();
  // One yes covers each command on the line.
  expect(first.remember).toBe("cd, echo one");
  await a.call("answer", { id: first.id, answer: { choice: "remember" } });
  expect((await a.next("idle")).status).toBe("done");
  // The same commands, chained another way, go straight through.
  await a.call("send", { text: task("again", [{ name: "bash", input: { command: "echo one two; cd ." } }, "Ran again."]) });
  expect((await a.next("idle")).status).toBe("done");
  expect(a.events.filter((e) => e.type === "ask")).toHaveLength(1);
  await a.call("setMode", { mode: "full-auto" });
  await a.close();

  // A chat opened afterwards starts in the mode that was chosen, and asks nothing.
  const b = app(d, ["chat", "--cwd", folder, "--model", "lab/small", "--sandbox", "off", "--no-gate"]);
  expect((await b.next("ready")).state.mode).toBe("full-auto");
  await b.call("send", { text: task("more", [{ name: "bash", input: { command: "echo three > three.txt" } }, "Wrote it."]) });
  expect((await b.next("idle")).status).toBe("done");
  expect(b.events.some((e) => e.type === "ask")).toBe(false);
  expect(existsSync(join(d.project, "three.txt"))).toBe(true);
  await b.close();
}, SLOW);

test("going back to a message returns the files, the conversation and the words", async () => {
  d.file("a.txt", "one\n");
  const a = app(d, args());
  await a.next("ready");
  await a.call("send", { text: task("first", [{ name: "write", input: { path: "a.txt", content: "two\n" } }, "Done."]) });
  await a.next("idle");
  await a.call("send", { text: task("second", [{ name: "write", input: { path: "b.txt", content: "new\n" } }, "Done."]) });
  await a.next("idle");
  const { points } = await a.call<{ points: { id: number; label: string }[] }>("history");
  expect(points.map((p) => p.label)).toEqual(["second", "first"]);
  const back = await a.call<{ text: string }>("goBack", { point: points[0]!.id });
  expect(back.text.startsWith("second")).toBe(true);
  expect(existsSync(join(d.project, "b.txt"))).toBe(false);
  expect(text("a.txt")).toBe("two\n");
  const now = await a.next("ready");
  expect(now.items.filter((i) => i.kind === "user")).toHaveLength(1);
  await a.close();
  // Closed before the next message, both are still there: the one it went back to, and the one that was left.
  const b = app(d, [...args(), "--session", now.state.id]);
  expect((await b.next("ready")).items.filter((i) => i.kind === "user")).toEqual(now.items.filter((i) => i.kind === "user"));
  await b.close();
  const chats = app(d, ["account"]);
  expect(await chats.call<PastChat[]>("chats", { folder })).toHaveLength(2);
  await chats.close();
}, SLOW);

test("the account side lists providers, refuses a bad key and saves a tested model", async () => {
  // A provider that wants a key, and turns down every key but one.
  const guard = Bun.serve({ port: 0, fetch: (req) => (req.headers.get("authorization") === "Bearer good-key" ? Response.json({ data: [{ id: "m1" }] }) : new Response('{"error":{"message":"bad key"}}', { status: 401 })) });
  writeFileSync(join(d.home, "providers.json"), JSON.stringify({ lab: { wire: "openai", baseUrl: d.model.url }, locked: { wire: "openai", baseUrl: `http://127.0.0.1:${guard.port}/`, keyEnv: "LOCKED_KEY" } }));
  const a = app(d, ["account"]);
  const before = await a.call<{ model?: string; providers: ProviderRow[] }>("state");
  expect(before.model).toBeUndefined();
  expect(before.providers.find((p) => p.id === "locked")).toMatchObject({ ready: false, signIn: "key" });
  expect(await refusal(a.call("saveKey", { provider: "locked", key: "wrong" }))).toContain("bad key");
  await a.call("saveKey", { provider: "locked", key: "good-key" });
  expect(await refusal(a.call("saveKey", { provider: "locked", key: "wrong" }))).toContain("bad key");
  expect(await a.call<string[]>("models", { provider: "locked" })).toEqual(["m1"]);
  await a.call("useModel", { model: "lab/small" });
  expect((await a.call<{ model?: string }>("state")).model).toBe("lab/small");
  expect(await refusal(a.call("nonsense"))).toContain("does not know");
  await a.close();
  guard.stop(true);
}, SLOW);

test("a conversation that cannot open says why", async () => {
  const a = app(d, ["chat"]);
  expect((await a.next("failed")).message).toContain("No model is chosen");
  expect(await a.close()).toBe(1);
}, SLOW);

test("settings and keys that are damaged are put aside, and choosing a model starts new ones", async () => {
  const [config, keys] = [join(d.home, "config.json"), join(d.home, "auth.json")];
  writeFileSync(config, '{"model": "lab/sm');
  writeFileSync(keys, "{");
  const chat = app(d, ["chat", "--cwd", folder]);
  expect((await chat.next("failed")).message).toBe("Your settings file is damaged and cannot be read. Choose a model to start a new one.");

  const a = app(d, ["account"]);
  const state = await a.call<{ model?: string; providers: ProviderRow[]; trouble?: string }>("state");
  expect(state.model).toBeUndefined();
  expect(state.providers.length).toBeGreaterThan(3);
  expect(state.trouble).toContain("keys was damaged");
  expect(state.trouble).toContain("Choose a model to start a new one");
  // Nothing is dropped before the person has chosen: the damaged settings may have kept commands in the sandbox.
  expect(readFileSync(config, "utf8")).toBe('{"model": "lab/sm');
  await a.call("useModel", { model: "lab/small" });
  expect(await a.call<{ model?: string }>("state")).toMatchObject({ model: "lab/small" });
  expect(readFileSync(`${config}.damaged`, "utf8")).toBe('{"model": "lab/sm');
  expect(readFileSync(`${keys}.damaged`, "utf8")).toBe("{");
  await a.close();
}, SLOW);

test("closing the app in the middle of work keeps the conversation", async () => {
  d.file("a.txt", "one\n");
  const a = app(d, args());
  await a.next("ready");
  await a.call("send", { text: task("clean up the notes", [{ name: "bash", input: { command: "echo hi" } }, "Done."]) });
  await a.asked();
  await a.close();
  const chats = app(d, ["account"]);
  const [past] = await chats.call<PastChat[]>("chats", { folder });
  expect(past?.title).toBe("clean up the notes");
  await chats.close();
}, SLOW);

test("the app signs in to a Claude plan in the browser, pastes the code, and signs out", async () => {
  // A stand-in for Anthropic's token endpoint, so no real sign-in is made.
  const anthropic = Bun.serve({ port: 0, fetch: async (req) => {
    const body = (await req.json()) as { code?: string };
    if (!body.code) return Response.json({ error: "invalid_request" }, { status: 400 });
    return Response.json({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, subscriptionType: "max" });
  } });
  const env = {
    KEYSER_CLAUDE_AUTH_URL: `http://127.0.0.1:${anthropic.port}/authorize`,
    KEYSER_CLAUDE_TOKEN_URL: `http://127.0.0.1:${anthropic.port}/token`,
    KEYSER_CLAUDE_REDIRECT_URI: "http://127.0.0.1/callback",
    KEYSER_CLAUDE_CLIENT_ID: "test-client",
  };
  const a = app(d, ["account"], env);
  const claude = (await a.call<{ providers: ProviderRow[] }>("state")).providers.find((p) => p.id === "claude")!;
  expect(claude).toMatchObject({ ready: false, signIn: "browser", needsCode: true, plan: true });
  expect(claude.about!.join(" ")).toContain("Anthropic's terms");

  // Signing in opens the browser (an event the app turns into an open link), then waits for the code.
  await a.call("signIn", { provider: "claude" });
  const opened = a.events.find((e) => e.type === "browser");
  expect(opened?.type === "browser" && opened.url.includes(`127.0.0.1:${anthropic.port}`)).toBe(true);
  await a.call("submitCode", { code: "the-code" });
  expect((await a.call<{ providers: ProviderRow[] }>("state")).providers.find((p) => p.id === "claude")).toMatchObject({ ready: true, signIn: "none" });

  // Signing out forgets it, and a cancelled sign-in leaves no code waiting.
  expect(await a.call("signOut", { provider: "claude" })).toBeNull();
  expect((await a.call<{ providers: ProviderRow[] }>("state")).providers.find((p) => p.id === "claude")!.ready).toBe(false);
  await a.call("signIn", { provider: "claude" });
  await a.call("cancelSignIn");
  expect(await refusal(a.call("submitCode", { code: "x" }))).toContain("no Claude sign-in");
  await a.close();
  anthropic.stop(true);
}, SLOW);

test("a Claude sign-in found in Claude Code is named as such, and the person can still sign in themselves", async () => {
  const anthropic = Bun.serve({ port: 0, fetch: () => Response.json({ access_token: "at-own", refresh_token: "rt-own", expires_in: 3600 }) });
  const env = {
    KEYSER_CLAUDE_AUTH_URL: `http://127.0.0.1:${anthropic.port}/authorize`,
    KEYSER_CLAUDE_TOKEN_URL: `http://127.0.0.1:${anthropic.port}/token`,
    KEYSER_CLAUDE_REDIRECT_URI: "http://127.0.0.1/callback",
    KEYSER_CLAUDE_CLIENT_ID: "test-client",
  };
  const theirs = join(d.home, ".claude", ".credentials.json");
  mkdirSync(join(d.home, ".claude"), { recursive: true });
  const saved = JSON.stringify({ claudeAiOauth: { accessToken: "at-cc", refreshToken: "rt-cc", expiresAt: Date.now() + 3_600_000 } });
  writeFileSync(theirs, saved);
  const a = app(d, ["account"], env);
  const row = async () => (await a.call<{ providers: ProviderRow[] }>("state")).providers.find((p) => p.id === "claude")!;

  const found = await row();
  expect(found).toMatchObject({ ready: true, borrowedFrom: "Claude Code", signIn: "browser", needsCode: true });
  expect(found.note).toContain("Claude Code");
  expect(found.plan).toBeUndefined();

  // Their own sign-in takes its place, and signing out of it goes back to the one that was found, which is left alone.
  await a.call("signIn", { provider: "claude" });
  await a.call("submitCode", { code: "the-code" });
  const own = await row();
  expect(own).toMatchObject({ ready: true, signIn: "none", plan: true });
  expect(own.borrowedFrom).toBeUndefined();
  await a.call("signOut", { provider: "claude" });
  expect((await row()).borrowedFrom).toBe("Claude Code");
  expect(readFileSync(theirs, "utf8")).toBe(saved);
  await a.close();
  anthropic.stop(true);
}, SLOW);
