// Sign in with a Claude plan (Pro or Max), natively. keyser runs its own OAuth 2.0 flow with PKCE against Anthropic, the
// same one Claude Code uses: open the browser to claude.ai, approve, and paste back the authorization code it shows.
// The access and refresh tokens are kept in ~/.keyser/claude.json, readable only by the owner, and refreshed before they
// expire, so the harness's own engine can call the Anthropic API on the user's plan. If keyser has no sign-in of its own
// but Claude Code is installed and signed in, its stored credentials (~/.claude/.credentials.json) are used instead.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { homeDir } from "../providers/registry.ts";

type Env = Record<string, string | undefined>;

/** Claude Code's public OAuth client. There is no secret: the flow is protected by PKCE. */
const CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const AUTHORIZE_URL = "https://claude.ai/oauth/authorize";
/** Token exchange and refresh. The same endpoint Claude Code uses. */
const TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
/** The copy-paste redirect: Anthropic shows the authorization code on this page for the user to paste back. */
const REDIRECT_URI = "https://console.anthropic.com/oauth/code/callback";
const SCOPES = "org:create_api_key user:profile user:inference";
/** Refresh this long before the access token expires. Matches Claude Code's own 5-minute window. */
const REFRESH_MARGIN_MS = 5 * 60_000;
/** Errors that mean the grant is gone and the user has to sign in again. */
const TERMINAL = ["invalid_grant", "invalid_request", "unauthorized_client"];

const clientId = (env: Env) => env.KEYSER_CLAUDE_CLIENT_ID ?? CLIENT_ID;
const authorizeUrl = (env: Env) => env.KEYSER_CLAUDE_AUTH_URL ?? AUTHORIZE_URL;
const tokenUrl = (env: Env) => env.KEYSER_CLAUDE_TOKEN_URL ?? TOKEN_URL;
const redirectUri = (env: Env) => env.KEYSER_CLAUDE_REDIRECT_URI ?? REDIRECT_URI;

/** The shape Claude Code writes to .credentials.json. Only the fields this module reads. */
interface StoredCredentials {
  claudeAiOauth?: { accessToken: string; refreshToken: string; expiresAt: number; scopes?: string[]; subscriptionType?: string };
  [key: string]: unknown;
}

export interface Session {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes?: string[];
  subscriptionType?: string;
  /** "keyser" for keyser's own sign-in, "claude-code" when the tokens come from an installed Claude Code. */
  source: "keyser" | "claude-code";
}

const sessionFile = (env: Env) => join(homeDir(env), "claude.json");
const credentialsFile = (env: Env) => join(env.USERPROFILE || env.HOME || homedir(), ".claude", ".credentials.json");

function loadNative(env: Env): Session | undefined {
  const path = sessionFile(env);
  if (!existsSync(path)) return undefined;
  try {
    const d = JSON.parse(readFileSync(path, "utf8")) as Partial<Session>;
    if (!d.accessToken || !d.refreshToken) return undefined;
    return { accessToken: d.accessToken, refreshToken: d.refreshToken, expiresAt: Number(d.expiresAt ?? 0), scopes: d.scopes, subscriptionType: d.subscriptionType, source: "keyser" };
  } catch {
    return undefined;
  }
}

function loadClaudeCode(env: Env): Session | undefined {
  const path = credentialsFile(env);
  if (!existsSync(path)) return undefined;
  try {
    const oauth = (JSON.parse(readFileSync(path, "utf8")) as StoredCredentials).claudeAiOauth;
    if (!oauth?.accessToken || !oauth?.refreshToken) return undefined;
    return { accessToken: oauth.accessToken, refreshToken: oauth.refreshToken, expiresAt: oauth.expiresAt, scopes: oauth.scopes, subscriptionType: oauth.subscriptionType, source: "claude-code" };
  } catch {
    return undefined;
  }
}

/** keyser's own sign-in if there is one, else the installed Claude Code's. */
export function loadSession(env: Env = process.env): Session | undefined {
  return loadNative(env) ?? loadClaudeCode(env);
}

/** Writes keyser's own session, readable only by its owner. */
function saveNative(session: Session, env: Env): string {
  const path = sessionFile(env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  const { accessToken, refreshToken, expiresAt, scopes, subscriptionType } = session;
  writeFileSync(tmp, JSON.stringify({ accessToken, refreshToken, expiresAt, scopes, subscriptionType }, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
  chmodSync(path, 0o600);
  return path;
}

/** Writes refreshed tokens back into Claude Code's credentials file without touching other keys. */
function saveRefreshedClaudeCode(session: Session, env: Env): void {
  const path = credentialsFile(env);
  if (!existsSync(path)) return;
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as StoredCredentials;
    if (!data.claudeAiOauth) return;
    data.claudeAiOauth.accessToken = session.accessToken;
    data.claudeAiOauth.refreshToken = session.refreshToken;
    data.claudeAiOauth.expiresAt = session.expiresAt;
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data) + "\n");
    renameSync(tmp, path);
  } catch {
    // Best effort: a failed write leaves the existing file untouched.
  }
}

const b64url = (buf: Buffer) => buf.toString("base64url");
const SECRET = ["code", "code_verifier", "access_token", "refresh_token", "state"];
const redact = (params: URLSearchParams) => [...params].map(([k, v]) => (SECRET.includes(k) ? `${k}=(${v.length} chars, hidden)` : `${k}=${v}`)).join(", ");

async function post(url: string, payload: Record<string, string>): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/plain, */*" },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    body = { error_description: text.slice(0, 300) };
  }
  return { ok: res.ok, status: res.status, body };
}

const errorOf = (status: number, body: Record<string, unknown>) => (typeof body.error === "string" ? body.error : `HTTP ${status}`);
const detailOf = (body: Record<string, unknown>) => (typeof body.error_description === "string" && body.error_description.trim() ? ` ${body.error_description.trim().slice(0, 300)}` : "");

function sessionFrom(body: Record<string, unknown>, previous?: Session): Session {
  const accessToken = String(body.access_token ?? "");
  const refreshToken = String(body.refresh_token ?? previous?.refreshToken ?? "");
  if (!accessToken || !refreshToken) throw new Error("The sign-in response was missing a token. Nothing was saved.");
  const scopes = typeof body.scope === "string" ? body.scope.split(/\s+/).filter(Boolean) : previous?.scopes;
  const account = body.account as { subscription_type?: string } | undefined;
  const subscriptionType = account?.subscription_type ?? (typeof body.subscription_type === "string" ? body.subscription_type : previous?.subscriptionType);
  return { accessToken, refreshToken, expiresAt: Date.now() + Number(body.expires_in ?? 3600) * 1000, scopes, subscriptionType, source: previous?.source ?? "keyser" };
}

export interface LoginOptions {
  env?: Env;
  /** Shows the URL to the user and opens the browser. */
  open: (url: string) => void;
  /** Reads the authorization code Anthropic shows after approval. */
  prompt: () => Promise<string>;
  /** Receives lines that describe each step with every code, token and verifier hidden. */
  debug?: (line: string) => void;
}

/** Runs the browser sign-in and stores keyser's own tokens. */
export async function login(opts: LoginOptions): Promise<Session> {
  const env = opts.env ?? process.env;
  const debug = opts.debug ?? (() => {});
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(32));
  const params = new URLSearchParams({
    code: "true",
    client_id: clientId(env),
    response_type: "code",
    redirect_uri: redirectUri(env),
    scope: SCOPES,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });
  debug(`authorize: ${authorizeUrl(env)}?${redact(params)}`);
  opts.open(`${authorizeUrl(env)}?${params}`);

  const pasted = (await opts.prompt()).trim();
  if (!pasted) throw new Error("No authorization code was pasted. Nothing was saved.");
  // Anthropic returns the code and the state joined by '#'. Accept "code#state" or a bare code.
  const [code, returnedState] = pasted.split("#");
  if (!code) throw new Error("That authorization code was empty. Nothing was saved.");
  if (returnedState && returnedState !== state) throw new Error("The authorization code did not match this sign-in attempt. Nothing was saved.");

  const fields = { grant_type: "authorization_code", client_id: clientId(env), code, state: returnedState ?? state, redirect_uri: redirectUri(env), code_verifier: verifier };
  debug(`token request: ${redact(new URLSearchParams(fields))}`);
  const { ok, status, body } = await post(tokenUrl(env), fields);
  debug(`token response: HTTP ${status}, keys ${Object.keys(body).join(",") || "(none)"}`);
  if (!ok) throw new Error(`Anthropic rejected the sign-in (${errorOf(status, body)}).${detailOf(body)}`);
  const session = sessionFrom(body);
  saveNative(session, env);
  return session;
}

/** One refresh at a time across processes, so two runs never race a rotating token. */
async function withLock<T>(env: Env, fn: () => Promise<T>): Promise<T> {
  const lock = sessionFile(env) + ".lock";
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  for (let waited = 0; ; waited += 100) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch {
      if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > 30_000) rmSync(lock, { force: true });
      else if (waited > 20_000) throw new Error("Another process is holding the Claude credential lock.");
      else await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/** A valid access token for the signed-in Claude account, refreshed when it is close to expiry. */
export async function accessToken(env: Env = process.env): Promise<string> {
  const signIn = "Run `keyser login claude`.";
  let session = loadSession(env);
  if (!session) throw new Error(`Not signed in to Claude. ${signIn}`);
  if (session.expiresAt - Date.now() > REFRESH_MARGIN_MS) return session.accessToken;
  return withLock(env, async () => {
    // Another process may have refreshed while this one waited for the lock.
    session = loadSession(env);
    if (!session) throw new Error(`Not signed in to Claude. ${signIn}`);
    if (session.expiresAt - Date.now() > REFRESH_MARGIN_MS) return session.accessToken;
    const { ok, status, body } = await post(tokenUrl(env), { grant_type: "refresh_token", client_id: clientId(env), refresh_token: session.refreshToken });
    if (!ok) {
      const error = errorOf(status, body);
      if (TERMINAL.includes(error)) throw new Error(`The Claude sign-in has ended (${error}). ${signIn}`);
      throw new Error(`Could not refresh the Claude sign-in (${error}).${detailOf(body)}`);
    }
    const next = sessionFrom(body, session);
    if (session.source === "claude-code") saveRefreshedClaudeCode(next, env);
    else saveNative(next, env);
    return next.accessToken;
  });
}

/** Removes keyser's own sign-in. Returns whether there was one to remove. Claude Code's own credentials are left alone. */
export function logout(env: Env = process.env): boolean {
  const path = sessionFile(env);
  if (!existsSync(path)) return false;
  rmSync(path, { force: true });
  return true;
}
