// Sign in with ChatGPT, for plan-paid model calls. Follows OpenAI's published flow for open-source, locally run apps:
// https://developers.openai.com/siwc/token-sharing-open-source/sign-in
// A loopback redirect with PKCE, a client id issued on first sign-in, and rotating refresh tokens.
import { createHash, createPublicKey, randomBytes, randomUUID, verify, type JsonWebKeyInput } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homeDir } from "../providers/registry.ts";

const SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const RESOURCE = "https://api.openai.com/v1";
const REGISTER_CLIENT = "dynamic_agent_client";
const APP_NAME = "keyser";
const CALLBACK_PATH = "/auth/callback";
const DEFAULT_PORT = 1455;
/** Refresh this long before the access token expires. */
const REFRESH_MARGIN_MS = 5 * 60_000;
/** Refresh errors that mean the session is gone and the user has to sign in again. */
const TERMINAL = ["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"];

type Env = Record<string, string | undefined>;

export interface Session {
  /** Stable per-machine id, chosen before the first sign-in. */
  hostId: string;
  /** The client id OpenAI issued to this install. Kept across sign-outs. */
  clientId?: string;
  tokens?: { access: string; refresh: string; idToken: string; expiresAt: number; scope: string; sub: string; email?: string };
}

const issuer = (env: Env) => (env.KEYSER_CHATGPT_ISSUER ?? "https://auth.openai.com").replace(/\/$/, "");
const sessionFile = (env: Env) => join(homeDir(env), "chatgpt.json");

export function loadSession(env: Env = process.env): Session {
  const path = sessionFile(env);
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as Session;
  return { hostId: `urn:uuid:${randomUUID()}` };
}

function saveSession(session: Session, env: Env): void {
  const path = sessionFile(env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(session, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

const b64url = (buf: Buffer | Uint8Array) => Buffer.from(buf).toString("base64url");

async function postForm(url: string, fields: Record<string, string>): Promise<{ status: number; body: Record<string, unknown>; requestId: string }> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(fields).toString() });
  const requestId = res.headers.get("x-request-id") ?? res.headers.get("cf-ray") ?? "";
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    body = { error_description: text.slice(0, 500) };
  }
  return { status: res.status, body, requestId };
}

/** Field names with their lengths, and the values of the few fields that are not secret. For --debug output. */
const SHOWN = ["grant_type", "redirect_uri", "resource", "scope", "response_type", "code_challenge_method", "agent_name_hint", "error", "error_description", "token_type", "expires_in"];
function redact(fields: Iterable<[string, unknown]>): string {
  return [...fields]
    .map(([k, v]) => {
      const text = typeof v === "string" ? v : JSON.stringify(v) ?? "";
      if (SHOWN.includes(k)) return `${k}=${text.slice(0, 200)}`;
      if (k === "client_id") return `client_id=${text === REGISTER_CLIENT ? text : `${text.slice(0, 7)}...(${text.length} chars)`}`;
      return `${k}=(${text.length} chars, hidden)`;
    })
    .join(", ");
}

const errorCode = (body: Record<string, unknown>) => {
  const e = body.error;
  return typeof e === "string" ? e : e && typeof e === "object" ? String((e as { code?: unknown }).code ?? "") : "";
};

/** OpenAI's own words about a failure, for the user to read. Short, and never a code or token: those are not in error bodies. */
const errorDetail = (body: Record<string, unknown>) => {
  const e = body.error;
  const text = body.error_description ?? (e && typeof e === "object" ? (e as { message?: unknown }).message : undefined);
  return typeof text === "string" && text.trim() ? ` OpenAI said: ${text.trim().replace(/\s+/g, " ").slice(0, 300)}` : "";
};

async function discovery(env: Env): Promise<{ issuer: string; jwks_uri: string; revocation_endpoint?: string }> {
  const res = await fetch(`${issuer(env)}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`Could not read OpenAI's sign-in configuration (HTTP ${res.status}).`);
  return (await res.json()) as { issuer: string; jwks_uri: string; revocation_endpoint?: string };
}

const ALGS = ["RS256", "ES256"];

/** Verifies the ID token's signature against OpenAI's published keys, then its issuer, audience, expiry and nonce. */
export async function verifyIdToken(idToken: string, clientId: string, nonce: string, env: Env): Promise<{ sub: string; email?: string }> {
  const [h, p, s] = idToken.split(".");
  if (!h || !p || !s) throw new Error("The ID token is malformed.");
  const header = JSON.parse(Buffer.from(h, "base64url").toString()) as { alg: string; kid?: string };
  const claims = JSON.parse(Buffer.from(p, "base64url").toString()) as { iss?: string; aud?: string | string[]; exp?: number; nonce?: string; sub?: string; email?: string };
  if (!ALGS.includes(header.alg)) throw new Error(`The ID token uses an unsupported algorithm (${header.alg}).`);
  const config = await discovery(env);
  const jwks = (await (await fetch(config.jwks_uri)).json()) as { keys: (JsonWebKeyInput["key"] & { kid?: string })[] };
  const jwk = jwks.keys.find((k) => k.kid === header.kid) ?? (header.kid ? undefined : jwks.keys[0]);
  if (!jwk) throw new Error("The ID token was signed with a key OpenAI does not publish.");
  const key = createPublicKey({ key: jwk, format: "jwk" });
  // The header's algorithm must fit the published key's type, so a token cannot pick a weaker check.
  if ((header.alg === "RS256") !== (key.asymmetricKeyType === "rsa")) throw new Error("The ID token's algorithm does not match OpenAI's key.");
  const ok = verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"));
  if (!ok) throw new Error("The ID token's signature is not valid.");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== config.issuer) throw new Error("The ID token came from an unexpected issuer.");
  if (!aud.includes(clientId)) throw new Error("The ID token was issued to a different client.");
  if (!claims.exp || claims.exp * 1000 < Date.now()) throw new Error("The ID token has expired.");
  if (claims.nonce !== nonce) throw new Error("The ID token does not match this sign-in attempt.");
  if (!claims.sub) throw new Error("The ID token names no account.");
  return { sub: claims.sub, ...(claims.email ? { email: claims.email } : {}) };
}

export interface LoginOptions {
  env?: Env;
  /**
   * Shows the URL to the user and opens a browser. `attempt` is 2 when OpenAI refused the first code of a new
   * registration and the sign-in is repeated once with the registration it issued.
   */
  open: (url: string, attempt: number) => void;
  /** Receives lines that describe each step with every code, token and verifier hidden. */
  debug?: (line: string) => void;
  timeoutMs?: number;
  /** Ends the wait for the browser, so an app can cancel the sign-in. */
  signal?: AbortSignal;
}

/** Thrown when the token endpoint refuses a code, so the caller can tell that apart from every other failure. */
class ExchangeRejected extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

export async function login(opts: LoginOptions): Promise<Session> {
  const env = opts.env ?? process.env;
  const first = loadSession(env);
  // The host id is saved before the first sign-in, so every later attempt presents the same one.
  saveSession(first, env);
  try {
    return await authorize(opts, env, first, 1);
  } catch (err) {
    // OpenAI's flow: when the code of a new registration is refused, authorize again with the client id it issued.
    const issued = loadSession(env).clientId;
    if (!(err instanceof ExchangeRejected) || err.code !== "invalid_grant" || first.clientId || !issued) throw err;
    opts.debug?.("first exchange refused with invalid_grant; repeating once with the issued client id");
    return authorize(opts, env, loadSession(env), 2);
  }
}

async function authorize(opts: LoginOptions, env: Env, session: Session, attempt: number): Promise<Session> {
  const debug = opts.debug ?? (() => {});
  const verifier = b64url(randomBytes(32));
  const state = b64url(randomBytes(16));
  const nonce = b64url(randomBytes(16));

  let hits = 0;
  let settle: (v: URLSearchParams) => void = () => {};
  const callback = new Promise<URLSearchParams>((resolve) => (settle = resolve));
  const handler = (req: Request) => {
    const url = new URL(req.url);
    // Only a real answer ends the wait: a stray request to the address must not.
    if (url.pathname !== CALLBACK_PATH || !(url.searchParams.has("code") || url.searchParams.has("error"))) return new Response("Not found", { status: 404 });
    debug(`callback request ${++hits}: ${redact(url.searchParams)}`);
    settle(url.searchParams);
    return new Response("Signed in. You can close this tab and go back to Keyser.", { headers: { "content-type": "text/plain" } });
  };
  // The listener is up before the browser opens. The redirect must name 127.0.0.1, never localhost.
  let server;
  try {
    server = Bun.serve({ hostname: "127.0.0.1", port: Number(env.KEYSER_CHATGPT_PORT ?? DEFAULT_PORT), fetch: handler });
  } catch {
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  }
  const redirectUri = `http://127.0.0.1:${server.port}${CALLBACK_PATH}`;
  try {
    const challenge = b64url(createHash("sha256").update(verifier).digest());
    const params = new URLSearchParams({
      client_id: session.clientId ?? REGISTER_CLIENT,
      ext_agent_host_id: session.hostId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: SCOPE,
      resource: RESOURCE,
      state,
      nonce,
      code_challenge_method: "S256",
      code_challenge: challenge,
    });
    if (!session.clientId) params.set("agent_name_hint", APP_NAME);
    else if (session.tokens?.idToken) params.set("id_token_hint", session.tokens.idToken);
    debug(`attempt ${attempt}, authorize: ${redact(params)}`);
    opts.open(`${issuer(env)}/api/accounts/authorize?${params}`, attempt);

    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Sign-in timed out waiting for the browser.")), opts.timeoutMs ?? 5 * 60_000).unref());
    const cancelled = new Promise<never>((_, reject) => {
      if (opts.signal?.aborted) reject(new Error("Sign-in was cancelled."));
      opts.signal?.addEventListener("abort", () => reject(new Error("Sign-in was cancelled.")), { once: true });
    });
    const result = await Promise.race([callback, timeout, cancelled]);
    // State is checked before anything else in the callback is trusted.
    if (result.get("state") !== state) throw new Error("The sign-in response did not match this attempt. Nothing was saved.");
    if (result.get("error")) throw new Error(result.get("error") === "access_denied" ? "Sign-in was declined." : `Sign-in failed: ${result.get("error_description") ?? result.get("error")}`);
    const code = result.get("code");
    const returned = result.get("client_id");
    if (session.clientId && returned && returned !== session.clientId) throw new Error("The sign-in response named a different app registration. Nothing was saved.");
    const clientId = session.clientId ?? returned;
    if (!code || !clientId || clientId === REGISTER_CLIENT) throw new Error("The sign-in response was incomplete.");
    // The issued id is kept from this moment, so a failed exchange is retried with it instead of registering again.
    if (!session.clientId) saveSession({ hostId: session.hostId, clientId }, env);

    const fields = { grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: redirectUri, resource: RESOURCE };
    debug(`token request: ${redact(Object.entries(fields))}; verifier matches the challenge sent: ${b64url(createHash("sha256").update(fields.code_verifier).digest()) === challenge}`);
    const { status, body, requestId } = await postForm(`${issuer(env)}/api/accounts/oauth/token`, fields);
    debug(`token response: HTTP ${status}${requestId ? `, request id ${requestId}` : ""}: ${redact(Object.entries(body))}`);
    if (status !== 200) {
      const error = errorCode(body) || `HTTP ${status}`;
      // Only what OpenAI sent is reported. It often sends a bare code, and then that is said.
      const said = errorDetail(body) || " OpenAI gave no explanation with it.";
      throw new ExchangeRejected(`OpenAI rejected the sign-in (${error}).${said}${requestId ? ` Request id: ${requestId}.` : ""}`, error);
    }
    const identity = await verifyIdToken(String(body.id_token), clientId, nonce, env);
    const next: Session = { hostId: session.hostId, clientId, tokens: tokensFrom(body, identity, undefined) };
    saveSession(next, env);
    return next;
  } finally {
    server.stop(true);
  }
}

function tokensFrom(body: Record<string, unknown>, identity: { sub: string; email?: string }, previous: Session["tokens"]): NonNullable<Session["tokens"]> {
  return {
    access: String(body.access_token),
    // Refresh tokens rotate: the replacement is stored with the new access token, never the old one.
    refresh: String(body.refresh_token ?? previous?.refresh ?? ""),
    idToken: String(body.id_token ?? previous?.idToken ?? ""),
    expiresAt: Date.now() + Number(body.expires_in ?? 3600) * 1000,
    scope: String(body.scope ?? previous?.scope ?? ""),
    ...identity,
  };
}

export const planUsageGranted = (session: Session) => (session.tokens?.scope ?? "").split(/\s+/).includes(PLAN_SCOPE);

/** One refresh at a time across processes, so two runs never race a rotating token. */
async function withLock<T>(env: Env, fn: () => Promise<T>): Promise<T> {
  const lock = sessionFile(env) + ".lock";
  for (let waited = 0; ; waited += 100) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch {
      // A lock older than 30 seconds belongs to a process that died.
      if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > 30_000) rmSync(lock, { force: true });
      else if (waited > 20_000) throw new Error("Another process is holding the ChatGPT sign-in lock.");
      else await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/** A valid access token for the signed-in account, refreshed when it is close to expiry. */
export async function accessToken(env: Env = process.env): Promise<string> {
  let session = loadSession(env);
  const signIn = "Run `keyser login chatgpt`.";
  if (!session.tokens || !session.clientId) throw new Error(`Not signed in to ChatGPT. ${signIn}`);
  if (!planUsageGranted(session)) throw new Error(`This ChatGPT sign-in did not approve plan usage. ${signIn} and allow it, or use an API key.`);
  if (session.tokens.expiresAt - Date.now() > REFRESH_MARGIN_MS) return session.tokens.access;
  return withLock(env, async () => {
    // Another process may have refreshed while this one waited for the lock.
    session = loadSession(env);
    const tokens = session.tokens;
    if (!tokens || !session.clientId) throw new Error(`Not signed in to ChatGPT. ${signIn}`);
    if (tokens.expiresAt - Date.now() > REFRESH_MARGIN_MS) return tokens.access;
    const { status, body } = await postForm(`${issuer(env)}/api/accounts/oauth/token`, {
      grant_type: "refresh_token", client_id: session.clientId, refresh_token: tokens.refresh, resource: RESOURCE,
    });
    if (status !== 200) {
      const code = errorCode(body);
      if (TERMINAL.includes(code)) {
        saveSession({ hostId: session.hostId, clientId: session.clientId }, env);
        throw new Error(`The ChatGPT sign-in has ended (${code}). ${signIn}`);
      }
      // Anything else may be temporary, so the credentials are kept.
      throw new Error(`Could not refresh the ChatGPT sign-in (${code || `HTTP ${status}`}).${errorDetail(body)}`);
    }
    const next = tokensFrom(body, { sub: tokens.sub, ...(tokens.email ? { email: tokens.email } : {}) }, tokens);
    saveSession({ ...session, tokens: next }, env);
    return next.access;
  });
}

/** Revokes the session with OpenAI and clears local tokens. Returns whether the revocation was confirmed. */
export async function logout(env: Env = process.env): Promise<boolean> {
  const session = loadSession(env);
  if (!session.tokens || !session.clientId) return true;
  let confirmed = false;
  try {
    const endpoint = (await discovery(env)).revocation_endpoint;
    if (endpoint) confirmed = (await postForm(endpoint, { token: session.tokens.refresh, token_type_hint: "refresh_token", client_id: session.clientId })).status === 200;
  } catch {
    confirmed = false;
  }
  // The issued client id and host id stay, so the next sign-in reuses this registration.
  saveSession({ hostId: session.hostId, clientId: session.clientId }, env);
  return confirmed;
}
