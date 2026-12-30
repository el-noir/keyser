import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { accessToken, loadSession, login, logout } from "../../src/auth/claude.ts";
import { tmp } from "../helpers.ts";

type Env = Record<string, string | undefined>;

/** A stand-in for Anthropic's OAuth token endpoint that enforces PKCE and rotates refresh tokens. */
function fakeAnthropic() {
  let refresh = "rt-1";
  let authorized: { challenge: string; state: string } | undefined;
  let refreshError: string | undefined;
  const tokenCalls: Record<string, string>[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req): Promise<Response> {
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
      if (new URL(req.url).pathname !== "/token") return new Response("not found", { status: 404 });
      const f = (await req.json()) as Record<string, string>;
      tokenCalls.push(f);
      if (f.grant_type === "authorization_code") {
        const challenge = createHash("sha256").update(f.code_verifier ?? "").digest("base64url");
        if (!authorized || authorized.challenge !== challenge || authorized.state !== f.state) return json({ error: "invalid_grant", error_description: "PKCE check failed." }, 400);
        return json({ access_token: "at-1", refresh_token: refresh, expires_in: 3600, scope: "org:create_api_key user:profile user:inference", account: { subscription_type: "max" } });
      }
      if (f.grant_type === "refresh_token") {
        if (refreshError) return json({ error: refreshError }, 400);
        if (f.refresh_token !== refresh) return json({ error: "invalid_grant" }, 400);
        refresh = `rt-${Number(refresh.slice(3)) + 1}`;
        return json({ access_token: `at-${refresh.slice(3)}`, refresh_token: refresh, expires_in: 3600 });
      }
      return json({ error: "unsupported_grant_type" }, 400);
    },
  });
  return {
    base: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
    /** Mimics Anthropic's consent page remembering the challenge; returns the state to echo back. */
    authorize(url: string) {
      const q = new URL(url).searchParams;
      authorized = { challenge: q.get("code_challenge")!, state: q.get("state")! };
      return q.get("state")!;
    },
    get tokenCalls() {
      return tokenCalls;
    },
    fail(error: string) {
      refreshError = error;
    },
  };
}

const servers: { stop: () => void }[] = [];
afterEach(() => {
  while (servers.length) servers.pop()!.stop();
});

function setup() {
  const api = fakeAnthropic();
  servers.push(api);
  const home = tmp();
  const env: Env = {
    KEYSER_HOME: tmp(),
    HOME: home,
    USERPROFILE: home,
    KEYSER_CLAUDE_TOKEN_URL: `${api.base}/token`,
    KEYSER_CLAUDE_AUTH_URL: `${api.base}/authorize`,
    KEYSER_CLAUDE_REDIRECT_URI: `${api.base}/callback`,
  };
  return { api, env };
}

const sessionPath = (env: Env) => join(env.KEYSER_HOME!, "claude.json");

async function signIn(api: { authorize(url: string): string }, env: Env, code = "the-code") {
  let state = "";
  return login({ env, open: (url) => void (state = api.authorize(url)), prompt: async () => `${code}#${state}` });
}

test("login splits code#state, sends the PKCE verifier, and stores the tokens", async () => {
  const { api, env } = setup();
  const session = await signIn(api, env);
  expect(session).toMatchObject({ accessToken: "at-1", refreshToken: "rt-1", subscriptionType: "max", source: "keyser" });
  expect(session.scopes).toContain("user:inference");
  const call = api.tokenCalls[0]!;
  expect(call.grant_type).toBe("authorization_code");
  expect(call.code).toBe("the-code");
  expect(typeof call.code_verifier).toBe("string");
  expect(JSON.parse(readFileSync(sessionPath(env), "utf8")).accessToken).toBe("at-1");
  expect(loadSession(env)?.accessToken).toBe("at-1");
});

test("a pasted code whose state does not match the attempt is refused and nothing is saved", async () => {
  const { api, env } = setup();
  await expect(login({ env, open: (url) => void api.authorize(url), prompt: async () => "the-code#not-the-state" })).rejects.toThrow(/did not match/);
  expect(existsSync(sessionPath(env))).toBe(false);
  expect(api.tokenCalls).toHaveLength(0);
});

test("accessToken refreshes an expired token and rotates the refresh token", async () => {
  const { api, env } = setup();
  await signIn(api, env);
  const stored = JSON.parse(readFileSync(sessionPath(env), "utf8"));
  writeFileSync(sessionPath(env), JSON.stringify({ ...stored, expiresAt: Date.now() - 1000 }));
  expect(await accessToken(env)).toBe("at-2");
  const after = JSON.parse(readFileSync(sessionPath(env), "utf8"));
  expect(after).toMatchObject({ accessToken: "at-2", refreshToken: "rt-2" });
});

test("a terminal refresh error ends the sign-in and tells the user to sign in again", async () => {
  const { api, env } = setup();
  await signIn(api, env);
  const stored = JSON.parse(readFileSync(sessionPath(env), "utf8"));
  writeFileSync(sessionPath(env), JSON.stringify({ ...stored, expiresAt: Date.now() - 1000 }));
  api.fail("invalid_grant");
  await expect(accessToken(env)).rejects.toThrow(/sign-in has ended/);
});

test("logout removes keyser's own session but not Claude Code's", async () => {
  const { api, env } = setup();
  await signIn(api, env);
  expect(logout(env)).toBe(true);
  expect(existsSync(sessionPath(env))).toBe(false);
  expect(logout(env)).toBe(false);
  await expect(accessToken(env)).rejects.toThrow(/Not signed in/);
});

test("with no keyser sign-in, an installed Claude Code's credentials are used", async () => {
  const { env } = setup();
  const dir = join(env.HOME!, ".claude");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "cc-at", refreshToken: "cc-rt", expiresAt: Date.now() + 3600_000, subscriptionType: "pro" } }));
  expect(loadSession(env)).toMatchObject({ accessToken: "cc-at", source: "claude-code", subscriptionType: "pro" });
  expect(await accessToken(env)).toBe("cc-at");
  expect(logout(env)).toBe(false);
  expect(existsSync(join(dir, ".credentials.json"))).toBe(true);
});
