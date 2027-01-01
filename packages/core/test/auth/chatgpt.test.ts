import { afterEach, describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { accessToken, loadSession, login, logout, planUsageGranted } from "../../src/auth/chatgpt.ts";
import { oneAtATime } from "../../src/auth/once.ts";
import { ResponsesProvider } from "../../src/providers/responses.ts";
import { ALL_TOOLS } from "../../src/tools/index.ts";
import type { Message } from "../../src/types.ts";
import { data, profile, tmp } from "../helpers.ts";

const b64 = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

/** A stand-in for auth.openai.com and api.openai.com that follows OpenAI's published sign-in flow. */
function fakeOpenAi(opts: { scope?: string; badSignature?: boolean; wrongState?: boolean; refuseNew?: boolean } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const log = { authorize: [] as URLSearchParams[], token: [] as URLSearchParams[], revoked: [] as URLSearchParams[], responses: [] as { auth: string | null; body: Record<string, unknown> }[] };
  const pending = new Map<string, { challenge: string; nonce: string; clientId: string; redirect: string; fresh: boolean }>();
  let refresh = "rt-1";
  let refreshError: string | undefined;
  const queue: (string[] | { status: number; body: string })[] = [];
  const scope = opts.scope ?? "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
  const idToken = (clientId: string, nonce: string, url: string) => {
    const head = `${b64({ alg: "RS256", kid: "k1" })}.${b64({ iss: url, aud: clientId, sub: "user-123", email: "dev@example.com", nonce, exp: Math.floor(Date.now() / 1000) + 600 })}`;
    const sig = sign("sha256", Buffer.from(opts.badSignature ? head + "x" : head), privateKey).toString("base64url");
    return `${head}.${sig}`;
  };
  const server = Bun.serve({
    port: 0,
    async fetch(req): Promise<Response> {
      const url = new URL(req.url);
      const self: string = `http://127.0.0.1:${server.port}`;
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (url.pathname === "/.well-known/openid-configuration") return json({ issuer: self, jwks_uri: `${self}/jwks`, revocation_endpoint: `${self}/revoke` });
      if (url.pathname === "/jwks") return json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }] });
      if (url.pathname === "/api/accounts/authorize") {
        const q = url.searchParams;
        log.authorize.push(q);
        const clientId = q.get("client_id") === "dynamic_agent_client" ? "oaiapp_issued1" : q.get("client_id")!;
        const code = `code-${log.authorize.length}`;
        pending.set(code, { challenge: q.get("code_challenge")!, nonce: q.get("nonce")!, clientId, redirect: q.get("redirect_uri")!, fresh: q.get("client_id") === "dynamic_agent_client" });
        const back = new URL(q.get("redirect_uri")!);
        back.searchParams.set("code", code);
        back.searchParams.set("state", opts.wrongState ? "someone-else" : q.get("state")!);
        if (q.get("client_id") === "dynamic_agent_client") back.searchParams.set("client_id", clientId);
        return Response.redirect(back.toString(), 302);
      }
      if (url.pathname === "/api/accounts/oauth/token") {
        const f = new URLSearchParams(await req.text());
        log.token.push(f);
        if (f.get("grant_type") === "authorization_code") {
          const p = pending.get(f.get("code")!);
          // What real sign-ins have shown: the code of a brand-new registration is refused with a bare error.
          if (p?.fresh && opts.refuseNew) return json({ error: "invalid_grant" }, 400);
          const challenge = createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url");
          if (!p || p.challenge !== challenge || p.clientId !== f.get("client_id") || p.redirect !== f.get("redirect_uri")) return json({ error: "invalid_grant", error_description: "PKCE verification failed." }, 400);
          return json({ access_token: "at-1", refresh_token: refresh, id_token: idToken(p.clientId, p.nonce, self), token_type: "Bearer", expires_in: 3600, scope });
        }
        if (refreshError) return json({ error: refreshError }, 400);
        if (f.get("refresh_token") !== refresh) return json({ error: "refresh_token_reused" }, 400);
        refresh = `rt-${Number(refresh.slice(3)) + 1}`;
        return json({ access_token: `at-${refresh.slice(3)}`, refresh_token: refresh, token_type: "Bearer", expires_in: 3600, scope });
      }
      if (url.pathname === "/revoke") {
        log.revoked.push(new URLSearchParams(await req.text()));
        return new Response("");
      }
      if (url.pathname === "/v1/responses") {
        log.responses.push({ auth: req.headers.get("authorization"), body: (await req.json()) as Record<string, unknown> });
        const r = queue.shift();
        if (!r) return new Response("empty", { status: 500 });
        return Array.isArray(r) ? new Response(r.join(""), { headers: { "content-type": "text/event-stream" } }) : new Response(r.body, { status: r.status });
      }
      return new Response("not found", { status: 404 });
    },
  });
  const url = `http://127.0.0.1:${server.port}`;
  const home = tmp();
  const env = { KEYSER_HOME: home, KEYSER_CHATGPT_ISSUER: url, KEYSER_CHATGPT_PORT: "0" };
  // The "browser": follow the authorize redirect back to the loopback listener.
  const open = (u: string) => void fetch(u).then((r) => r.text()).catch(() => {});
  return { url, env, home, log, queue, open, failRefresh: (code: string) => (refreshError = code), stop: () => server.stop(true) };
}

let fake: ReturnType<typeof fakeOpenAi> | undefined;
afterEach(() => { fake?.stop(); fake = undefined; });
const expire = (env: { KEYSER_HOME: string }) => {
  const path = join(env.KEYSER_HOME, "chatgpt.json");
  const s = JSON.parse(readFileSync(path, "utf8"));
  s.tokens.expiresAt = Date.now() + 60_000;
  writeFileSync(path, JSON.stringify(s));
};

describe("sign in with ChatGPT", () => {
  test("when the first code of a new registration is refused, the sign-in repeats once with the issued id", async () => {
    fake = fakeOpenAi({ refuseNew: true });
    const attempts: number[] = [];
    const lines: string[] = [];
    const session = await login({ env: fake.env, debug: (l) => lines.push(l), open: (u, attempt) => { attempts.push(attempt); fake!.open(u); } });
    expect(attempts).toEqual([1, 2]);
    expect(fake.log.authorize[0]!.get("client_id")).toBe("dynamic_agent_client");
    expect(fake.log.authorize[1]!.get("client_id")).toBe("oaiapp_issued1");
    expect(fake.log.authorize[1]!.has("agent_name_hint")).toBe(false);
    expect(fake.log.authorize[1]!.get("ext_agent_host_id")).toBe(session.hostId);
    expect(fake.log.authorize[1]!.get("state")).not.toBe(fake.log.authorize[0]!.get("state"));
    expect(session.tokens?.access).toBe("at-1");

    // The debug lines name every field and hide every secret.
    const text = lines.join("\n");
    expect(text).toContain("token request: grant_type=authorization_code, client_id=oaiapp_...(14 chars), code=(6 chars, hidden), code_verifier=(43 chars, hidden)");
    expect(text).toContain("verifier matches the challenge sent: true");
    expect(text).toContain("token response: HTTP 400: error=invalid_grant");
    expect(text).toContain("access_token=(4 chars, hidden)");
    for (const secret of [fake.log.token[0]!.get("code_verifier")!, fake.log.authorize[0]!.get("state")!, fake.log.authorize[0]!.get("code_challenge")!, "rt-1", "code-1"]) expect(text).not.toContain(secret);
  });

  test("a refusal that persists is reported in OpenAI's words only, and the registration is kept", async () => {
    fake = fakeOpenAi();
    const cut = (u: string) => fake!.open(u.replace(/code_challenge=[^&]{6}/, "code_challenge=broken"));
    await expect(login({ env: fake.env, open: cut })).rejects.toThrow("OpenAI rejected the sign-in (invalid_grant). OpenAI said: PKCE verification failed.");
    expect(fake.log.authorize).toHaveLength(2);
    expect(loadSession(fake.env)).toMatchObject({ clientId: "oaiapp_issued1" });
    expect(loadSession(fake.env).tokens).toBeUndefined();
    fake.stop();

    fake = fakeOpenAi();
    // A returning sign-in that is refused is not repeated.
    writeFileSync(join(fake.env.KEYSER_HOME, "chatgpt.json"), JSON.stringify({ hostId: "urn:uuid:1", clientId: "oaiapp_other" }));
    const bad = (u: string) => fake!.open(u.replace(/code_challenge=[^&]{6}/, "code_challenge=broken"));
    await expect(login({ env: fake.env, open: bad })).rejects.toThrow("PKCE verification failed");
    expect(fake.log.authorize).toHaveLength(1);
  });

  test("a bare refusal says OpenAI gave no explanation", async () => {
    fake = fakeOpenAi({ refuseNew: true });
    // The stand-in refuses every new registration, and here the repeat is turned back into one.
    const open = (u: string, attempt: number) => fake!.open(attempt === 1 ? u : u.replace("client_id=oaiapp_issued1", "client_id=dynamic_agent_client"));
    await expect(login({ env: fake.env, open })).rejects.toThrow("OpenAI rejected the sign-in (invalid_grant). OpenAI gave no explanation with it.");
  });

  test("a stray request to the callback address does not end the wait", async () => {
    fake = fakeOpenAi();
    const session = await login({
      env: fake.env,
      open: (u) => void fetch(new URL(u).searchParams.get("redirect_uri")!).then((r) => r.text()).then(() => fake!.open(u)),
    });
    expect(session.tokens?.access).toBe("at-1");
  });

  test("first sign-in registers a client, verifies the ID token and saves a private session file", async () => {
    fake = fakeOpenAi();
    const session = await login({ env: fake.env, open: fake.open });
    expect(session.clientId).toBe("oaiapp_issued1");
    expect(session.tokens).toMatchObject({ access: "at-1", refresh: "rt-1", sub: "user-123", email: "dev@example.com" });
    expect(planUsageGranted(session)).toBe(true);
    if (process.platform !== "win32") expect(statSync(join(fake.home, "chatgpt.json")).mode & 0o777).toBe(0o600);

    const q = fake.log.authorize[0]!;
    expect(q.get("client_id")).toBe("dynamic_agent_client");
    expect(q.get("agent_name_hint")).toBe("keyser");
    expect(q.get("ext_agent_host_id")).toBe(session.hostId);
    expect(session.hostId).toMatch(/^urn:uuid:/);
    expect(q.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    expect(q.get("scope")).toContain("chatgpt.tokens.use.direct");
    expect(q.get("resource")).toBe("https://api.openai.com/v1");
    expect(q.get("code_challenge_method")).toBe("S256");
    const t = fake.log.token[0]!;
    expect(t.get("client_id")).toBe("oaiapp_issued1");
    expect(t.get("redirect_uri")).toBe(q.get("redirect_uri"));
    expect(t.get("resource")).toBe("https://api.openai.com/v1");
  });

  test("a returning sign-in reuses the issued client and the same host id", async () => {
    fake = fakeOpenAi();
    const first = await login({ env: fake.env, open: fake.open });
    await login({ env: fake.env, open: fake.open });
    const q = fake.log.authorize[1]!;
    expect(q.get("client_id")).toBe("oaiapp_issued1");
    expect(q.get("agent_name_hint")).toBeNull();
    expect(q.get("id_token_hint")).toBe(first.tokens!.idToken);
    expect(q.get("ext_agent_host_id")).toBe(first.hostId);
  });

  test("a forged ID token or a mismatched state saves nothing", async () => {
    fake = fakeOpenAi({ badSignature: true });
    await expect(login({ env: fake.env, open: fake.open })).rejects.toThrow("signature is not valid");
    expect(loadSession(fake.env).tokens).toBeUndefined();
    fake.stop();
    fake = fakeOpenAi({ wrongState: true });
    await expect(login({ env: fake.env, open: fake.open })).rejects.toThrow("did not match this attempt");
    expect(fake.log.token).toHaveLength(0);
  });

  test("tokens refresh near expiry and the rotated refresh token is kept", async () => {
    fake = fakeOpenAi();
    await login({ env: fake.env, open: fake.open });
    expect(await accessToken(fake.env)).toBe("at-1");
    expect(fake.log.token).toHaveLength(1);
    expire(fake.env);
    // Two callers at once must produce one refresh, not a reuse of the old token.
    expect(await Promise.all([accessToken(fake.env), accessToken(fake.env)])).toEqual(["at-2", "at-2"]);
    expect(fake.log.token).toHaveLength(2);
    expect(fake.log.token[1]!.get("grant_type")).toBe("refresh_token");
    expect(fake.log.token[1]!.get("scope")).toBeNull();
    expect(loadSession(fake.env).tokens).toMatchObject({ access: "at-2", refresh: "rt-2", sub: "user-123" });
    expire(fake.env);
    expect(await accessToken(fake.env)).toBe("at-3");
  });

  test("a lock that a program left behind when it died does not keep anyone out, and one that is let go of is taken", async () => {
    const file = join(tmp(), "session.json");
    writeFileSync(`${file}.lock`, "");
    utimesSync(`${file}.lock`, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    let [inside, most] = [0, 0];
    const one = () => oneAtATime(file, async () => {
      most = Math.max(most, ++inside);
      await Bun.sleep(5);
      inside--;
    });
    await Promise.all([one(), one(), one(), one()]);
    expect(most).toBe(1);
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  test.skipIf(process.platform === "win32")("a dead lock that cannot be moved away does not stop everything else", async () => {
    // So long a name that there is none for the lock to be moved to.
    const file = join(tmp(), "s".repeat(240));
    writeFileSync(`${file}.lock`, "");
    utimesSync(`${file}.lock`, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    const waiting = oneAtATime(file, async () => "in");
    await Bun.sleep(150);
    rmSync(`${file}.lock`);
    expect(await waiting).toBe("in");
  });

  test("a dead session asks for a new sign-in; a temporary failure keeps the tokens", async () => {
    fake = fakeOpenAi();
    await login({ env: fake.env, open: fake.open });
    expire(fake.env);
    fake.failRefresh("server_busy");
    await expect(accessToken(fake.env)).rejects.toThrow("Could not refresh");
    expect(loadSession(fake.env).tokens?.refresh).toBe("rt-1");
    fake.failRefresh("refresh_token_invalidated");
    await expect(accessToken(fake.env)).rejects.toThrow("keyser login chatgpt");
    const after = loadSession(fake.env);
    expect(after.tokens).toBeUndefined();
    expect(after.clientId).toBe("oaiapp_issued1");
  });

  test("a sign-in without plan approval cannot make model calls", async () => {
    fake = fakeOpenAi({ scope: "openid profile email offline_access" });
    const session = await login({ env: fake.env, open: fake.open });
    expect(planUsageGranted(session)).toBe(false);
    await expect(accessToken(fake.env)).rejects.toThrow("did not approve plan usage");
    await expect(accessToken({ KEYSER_HOME: tmp() })).rejects.toThrow("Not signed in");
  });

  test("sign-out revokes the refresh token and keeps the registration", async () => {
    fake = fakeOpenAi();
    await login({ env: fake.env, open: fake.open });
    expect(await logout(fake.env)).toBe(true);
    expect(Object.fromEntries(fake.log.revoked[0]!)).toEqual({ token: "rt-1", token_type_hint: "refresh_token", client_id: "oaiapp_issued1" });
    expect(loadSession(fake.env)).toMatchObject({ clientId: "oaiapp_issued1" });
    expect(loadSession(fake.env).tokens).toBeUndefined();
  });
});

describe("responses wire on a ChatGPT plan", () => {
  const tools = [ALL_TOOLS.read!.spec];
  const completed = (output: unknown[]) => [
    data({ type: "response.output_text.delta", delta: "Look" }),
    data({ type: "response.output_text.delta", delta: "ing." }),
    data({ type: "response.completed", response: { model: "gpt-x", status: "completed", output, usage: { input_tokens: 500, output_tokens: 40, input_tokens_details: { cached_tokens: 400 } } } }),
  ];

  test("sends the signed-in token, replays reasoning items, and obeys the plan's request rules", async () => {
    fake = fakeOpenAi();
    await login({ env: fake.env, open: fake.open });
    const env = fake.env;
    const p = new ResponsesProvider("gpt-x", profile({ wire: "responses", effort: "medium" }), { baseUrl: fake.url + "/v1", token: () => accessToken(env), planUsage: true });
    const output = [
      { type: "reasoning", id: "rs_1", encrypted_content: "ENC", summary: [] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Looking." }] },
      { type: "function_call", call_id: "call_1", name: "read", arguments: '{"path":"a.txt"}' },
    ];
    fake.queue.push(completed(output), completed([{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] }]));
    const history: Message[] = [{ role: "user", text: "hi" }];
    let streamed = "";
    const r = await p.complete({ system: "SYS", tools, messages: history }, { onText: (d) => (streamed += d) });
    expect(streamed).toBe("Looking.");
    expect(r.stop).toBe("tool_use");
    expect(r.message.toolCalls).toEqual([{ id: "call_1", name: "read", input: { path: "a.txt" } }]);
    expect(r.usage).toEqual({ input: 100, output: 40, cacheRead: 400, cacheWrite: 0 });

    const sent = fake.log.responses[0]!;
    expect(sent.auth).toBe("Bearer at-1");
    expect(sent.body).toMatchObject({ model: "gpt-x", instructions: "SYS", store: false, stream: true, reasoning: { effort: "medium" }, input: [{ role: "user", content: "hi" }] });
    for (const banned of ["max_output_tokens", "temperature"]) expect(banned in sent.body).toBe(false);
    expect(JSON.stringify(sent.body.input)).not.toContain('"system"');
    expect(sent.body.tools).toEqual([{ type: "function", name: "read", description: tools[0]!.description, parameters: tools[0]!.schema, strict: false }]);

    history.push(r.message, { role: "tool", results: [{ id: "call_1", name: "read", output: "A", isError: false }] });
    expect((await p.complete({ system: "SYS", tools, messages: history }, {})).stop).toBe("end");
    expect(fake.log.responses[1]!.body.input).toEqual([{ role: "user", content: "hi" }, ...output, { type: "function_call_output", call_id: "call_1", output: "A" }]);
  });

  test("a plan usage limit is explained and not retried; a stream that just ends is an error", async () => {
    fake = fakeOpenAi();
    const p = new ResponsesProvider("gpt-x", profile({ wire: "responses" }), { baseUrl: fake.url + "/v1", token: "t", planUsage: true, secondMs: 5 });
    const req = { system: "S", tools, messages: [{ role: "user", text: "hi" }] as Message[] };
    fake.queue.push({ status: 429, body: JSON.stringify({ error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit" } }) });
    await expect(p.complete(req, {})).rejects.toThrow("usage limit for this app is reached");
    expect(fake.log.responses).toHaveLength(1);

    fake.queue.push([data({ type: "response.failed", response: { error: { code: "subscription_sharing_user_not_eligible" } } })]);
    await expect(p.complete(req, {})).rejects.toThrow("does not allow plan usage");
    fake.queue.push([data({ type: "response.output_text.delta", delta: "partial" })]);
    await expect(p.complete(req, {})).rejects.toThrow("stopped before it was finished");
    fake.queue.push([data({ type: "response.incomplete", response: { output: [], incomplete_details: { reason: "max_output_tokens" } } })]);
    expect((await p.complete(req, {})).stop).toBe("max_tokens");
  });
});
