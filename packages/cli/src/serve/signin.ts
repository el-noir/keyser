// Signing in from an app, where there is no terminal to talk to. ChatGPT uses keyser's own browser sign-in; a Claude
// plan uses keyser's own engine too, opening the browser and taking back the code Anthropic shows. Both save to the same
// files the terminal uses, so a sign-in made here serves the terminal and the other way round.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AccountEvent } from "@agent-harness/protocol/messages.ts";
import { login as chatgptLogin, logout as chatgptLogout, planUsageGranted } from "@agent-harness/core/auth/chatgpt.ts";
import { login as claudeLogin, logout as claudeLogout } from "@agent-harness/core/auth/claude.ts";
import { homeDir, loadProviders } from "@agent-harness/core/providers/registry.ts";

const asError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));

/** Keyser never sees the login itself; this is the one line the terminal shows too, kept short on purpose. */
export const CLAUDE_ABOUT = [
  "Anthropic's terms do not allow signing in to a Claude plan from programs other than its own, and an account that does so can be limited. An API key carries no such risk.",
];

/** Drives the sign-ins for one `keyser serve account`: one at a time, and all cancellable. */
export class SignIns {
  #going: AbortController | undefined;
  #paste: ((code: string) => void) | undefined;
  #claude: Promise<unknown> | undefined;

  constructor(private openPage: (url: string) => void) {}

  cancel(): null {
    this.#going?.abort();
    this.#going = undefined;
    this.#paste = undefined;
    this.#claude = undefined;
    return null;
  }

  async start(id: string): Promise<null> {
    this.cancel();
    const signal = (this.#going = new AbortController()).signal;
    if (id === "chatgpt") return this.#chatgpt(signal);
    if (loadProviders()[id]?.auth === "claude") return this.#startClaude(signal);
    throw new Error(`${id} is not signed in to from here.`);
  }

  /** ChatGPT finishes on its own: the browser hands the token back, so this waits for the whole flow. */
  async #chatgpt(signal: AbortSignal): Promise<null> {
    const steps: string[] = [];
    let session;
    try {
      session = await chatgptLogin({ signal, open: (url) => this.openPage(url), debug: (line) => steps.push(line) });
    } catch (e) {
      if (signal.aborted) throw new Error("Sign-in was cancelled.");
      // The steps never hold a code or token, so this file can be shared with someone who helps.
      const file = join(homeDir(), "sign-in.log");
      mkdirSync(homeDir(), { recursive: true, mode: 0o700 });
      writeFileSync(file, `${steps.join("\n")}\n`, { mode: 0o600 });
      throw new Error(`${asError(e).message} What was sent and returned, with codes and tokens hidden, is in ${file}.`);
    }
    if (!planUsageGranted(session)) throw new Error("You are signed in, but use of the plan was not allowed. Sign in again and allow it, or use an API key.");
    this.cancel();
    return null;
  }

  /** A Claude plan shows a code to paste, so this only opens the page; `submitCode` carries the code and finishes it. */
  async #startClaude(signal: AbortSignal): Promise<null> {
    let opened = () => {};
    const ready = new Promise<void>((resolve) => (opened = resolve));
    const paste = new Promise<string>((resolve, reject) => {
      this.#paste = resolve;
      signal.addEventListener("abort", () => reject(new Error("Sign-in was cancelled.")), { once: true });
    });
    const done = claudeLogin({
      open: (url) => {
        this.openPage(url);
        opened();
      },
      prompt: () => paste,
    }).catch((e) => {
      throw signal.aborted ? new Error("Sign-in was cancelled.") : asError(e);
    });
    this.#claude = done;
    // So an unawaited failure (the person cancelled, or never pasted) is not reported as unhandled.
    done.catch(() => {});
    await Promise.race([ready, done.then(() => {}, () => {})]);
    return null;
  }

  async submitCode(code: string): Promise<null> {
    const paste = this.#paste;
    const done = this.#claude;
    if (!paste || !done) throw new Error("There is no Claude sign-in waiting for a code.");
    this.#paste = undefined;
    paste(code);
    try {
      await done;
    } finally {
      if (this.#claude === done) this.cancel();
    }
    return null;
  }

  async signOut(id: string): Promise<string | null> {
    this.cancel();
    if (id === "chatgpt") return (await chatgptLogout()) ? null : "Signed out here, but OpenAI did not confirm it. You can disconnect Keyser in ChatGPT's settings.";
    if (loadProviders()[id]?.auth === "claude") {
      claudeLogout();
      return null;
    }
    throw new Error(`${id} is not signed out of from here.`);
  }
}
