// `keyser providers`, `keyser login` and `keyser logout`: saved keys and the ChatGPT and Claude sign-ins.
import { loadSession, login, logout, planUsageGranted } from "@agent-harness/core/auth/chatgpt.ts";
import { loadSession as loadClaudeSession, login as claudeLogin, logout as claudeLogout } from "@agent-harness/core/auth/claude.ts";
import { loadProviders, loadSavedKeys, resolveCredentials, saveKey, type ProviderEntry } from "@agent-harness/core/providers/registry.ts";
import { CLAUDE_CODE, CLAUDE_CODE_NOTICE, claudeCodeSignIn, claudeCodeSignOut, claudeCodeStatus, findClaude, installCommand, runInstaller } from "../providers/claudecode.ts";
import { SEARCH_SERVICES } from "@agent-harness/web/search.ts";
import { pickOne } from "@agent-harness/tui/setup/prompt.ts";
import { ask, askHidden, interactive } from "../io/input.ts";
import { listModels } from "../providers/models.ts";
import { keyedSearch, searchKeyName } from "../session/tools.ts";
import { UsageError } from "../io/usage.ts";

/** One provider's sign-in state in words, and whether it can be used as it is. */
export function providerStatus(id: string, entry: ProviderEntry): { ready: boolean; text: string } {
  const c = resolveCredentials(id, entry);
  if (entry.auth === "chatgpt") {
    const session = loadSession();
    if (!session?.tokens) return { ready: false, text: "not signed in (keyser login chatgpt)" };
    const granted = planUsageGranted(session);
    return { ready: granted, text: `signed in${session.tokens.email ? ` as ${session.tokens.email}` : ""}${granted ? "" : ", plan usage not approved"}` };
  }
  if (entry.auth === "claude") {
    const session = loadClaudeSession();
    if (!session) return { ready: false, text: "not signed in (keyser login claude)" };
    if (session.expiresAt < Date.now()) return { ready: false, text: "token expired (keyser login claude)" };
    const how = session.subscriptionType ? ` (${session.subscriptionType})` : session.source === "claude-code" ? " (via Claude Code)" : "";
    return { ready: true, text: `signed in to Claude${how}` };
  }
  if (c.source === "environment") return { ready: true, text: `key from ${entry.keyEnv}` };
  if (c.source === "saved") return { ready: true, text: "key saved by keyser login" };
  if (c.source === "not needed") return { ready: true, text: "no key needed" };
  return { ready: false, text: `no key (${entry.keyEnv})` };
}

/** Where web search gets its results as things stand, in one line. */
export function searchStatus(): string {
  const keys = keyedSearch();
  if (keys.length) return `${SEARCH_SERVICES[keys[0]!.service]!.label}, key ${keys[0]!.from === "saved" ? "saved by keyser login search" : `from ${SEARCH_SERVICES[keys[0]!.service]!.keyEnv}`}`;
  return "no search key: Claude's own search with an Anthropic API key, otherwise a keyless public search that can be unreliable (keyser login search adds a key)";
}

/** `keyser login search [service]` saves a key for a web search service; `keyser logout search` removes every saved one. */
async function searchAccount(command: "login" | "logout", wanted: string | undefined): Promise<number> {
  if (command === "logout") {
    for (const service of Object.keys(SEARCH_SERVICES)) saveKey(searchKeyName(service), undefined);
    process.stderr.write("Removed the saved search keys. Web search falls back to a keyless public search.\n");
    return 0;
  }
  let service = wanted;
  if (!service) {
    if (!interactive() || !process.stderr.isTTY) throw new UsageError(`Name a search service: keyser login search <${Object.keys(SEARCH_SERVICES).join("|")}>.`);
    service = await pickOne("Search", "Which web search service do you have a key for?", Object.entries(SEARCH_SERVICES).map(([id, def]) => ({ value: id, label: def.label, description: `key from ${def.signup}` })));
    if (!service) return 1;
  }
  const def = SEARCH_SERVICES[service];
  if (!def) throw new UsageError(`There is no search service "${service}". Choose one of: ${Object.keys(SEARCH_SERVICES).join(", ")}.`);
  process.stderr.write(`Get a key at ${def.signup}\n`);
  return saveKeyFromInput(searchKeyName(service), def.label);
}

export async function accounts(command: "providers" | "login" | "logout", name: string | undefined, extra?: string): Promise<number> {
  const providers = loadProviders();
  if (name === "search" && command !== "providers") return searchAccount(command, extra);
  if (command === "providers") {
    const wide = Math.max(...Object.keys(providers).map((id) => id.length), CLAUDE_CODE.length);
    for (const [id, entry] of Object.entries(providers)) process.stdout.write(`${id.padEnd(wide)} ${entry.wire.padEnd(10)} ${providerStatus(id, entry).text}\n`);
    process.stdout.write(`${CLAUDE_CODE.padEnd(wide)} ${"claude".padEnd(10)} ${claudeCodeStatus().text}\n`);
    process.stdout.write(`\n${"web search".padEnd(wide)} ${searchStatus()}\n`);
    return 0;
  }
  // claude-code runs the user's own installed Claude Code; its sign-in is Claude Code's own, started from here.
  if (name === CLAUDE_CODE) {
    if (command === "login") return signInWithClaudeCode();
    if (!findClaude()) throw new UsageError("Claude Code is not installed, so there is nothing to sign out of.");
    return claudeCodeSignOut();
  }
  const entry = name ? providers[name] : undefined;
  if (!name || !entry) throw new UsageError(`Name a provider: ${Object.keys(providers).join(", ")}, ${CLAUDE_CODE}.`);
  if (entry.auth === "chatgpt") {
    if (command === "login") return signInWithChatgpt();
    const confirmed = await logout();
    process.stderr.write(confirmed ? "Signed out of ChatGPT.\n" : "Local tokens were removed, but OpenAI did not confirm the sign-out. You can disconnect the app in ChatGPT Settings.\n");
    return 0;
  }
  if (entry.auth === "claude") {
    if (command === "login") return signInWithClaude();
    process.stderr.write(claudeLogout() ? "Signed out of Claude. Run `keyser login claude` to sign in again.\n" : "You were not signed in to Claude.\n");
    return 0;
  }
  if (command === "logout") {
    if (loadSavedKeys()[name] === undefined) {
      const fromEnv = entry.keyEnv && process.env[entry.keyEnv];
      process.stderr.write(`keyser has no saved key for ${name}.${fromEnv ? ` The key in use comes from ${entry.keyEnv}, which is set outside keyser.` : ""}\n`);
      return 0;
    }
    saveKey(name, undefined);
    process.stderr.write(`Removed the saved key for ${name}.\n`);
    return 0;
  }
  if (!entry.keyEnv) throw new UsageError(`${name} needs no key.`);
  return saveCheckedKey(name, entry);
}

/**
 * The command that opens an address in the default browser. On Windows, `explorer` opens a folder window for an
 * address with a query string, and `cmd /c start` cuts it at the first `&`; the URL handler takes it whole.
 */
export function browserCommand(url: string, platform: string = process.platform): string[] {
  if (platform === "win32") return ["rundll32", "url.dll,FileProtocolHandler", url];
  return [platform === "darwin" ? "open" : "xdg-open", url];
}

const note = (text: string) => process.stderr.write(text + "\n");

/**
 * `keyser login claude-code`: gets the user signed in to their own Claude Code. If the program is missing it shows
 * Anthropic's install command and runs it only after a yes. The sign-in itself is Claude Code's: keyser starts `claude
 * auth login` in this terminal and waits. It never sees, stores or sends the login.
 */
export async function signInWithClaudeCode(quiet = false): Promise<number> {
  if (!quiet) note(`${CLAUDE_CODE_NOTICE.join("\n")}\n`);
  if (!findClaude()) {
    const install = installCommand();
    note(`Claude Code is not installed on this computer. Anthropic's install command is:\n\n    ${install.shown}\n`);
    if (!interactive()) {
      note("Run it, then run `keyser login claude` again.");
      return 1;
    }
    const answer = (await ask("Run it now? It downloads and installs Claude Code from Anthropic. [y/N]: "))?.trim().toLowerCase();
    if (answer !== "y" && answer !== "yes") {
      note("Nothing was installed. Run the command above yourself, then `keyser login claude` again.");
      return 1;
    }
    const code = await runInstaller();
    if (code !== 0 || !findClaude()) {
      note(`\nThe installer ${code === 0 ? "finished, but keyser cannot find the `claude` program yet" : `stopped with code ${code}`}. Open a new terminal and run \`claude --version\`. If that works, run \`keyser login claude\` again; if not, see https://code.claude.com/docs/en/troubleshoot-install`);
      return 1;
    }
    note("\nClaude Code is installed.");
  }
  let status = claudeCodeStatus();
  if (!status.installed) {
    note(`keyser found a \`claude\` program at ${findClaude()} but it did not start. Run \`claude --version\` to see why.`);
    return 1;
  }
  if (!status.signedIn) {
    if (!interactive()) {
      note("Claude Code is not signed in. Run `keyser login claude` in a terminal, or run `claude auth login` yourself.");
      return 1;
    }
    note("Starting Claude Code's own sign-in. Follow what it says; it opens your browser.\n");
    if (!(await claudeCodeSignIn())) {
      note("\nClaude Code still says it is not signed in. Run `keyser login claude` to try again, or `claude auth login` to see its own messages.");
      return 1;
    }
    status = claudeCodeStatus();
  }
  note("Claude Code is signed in. Use --model claude/sonnet for keyser's own engine, or claude-code/sonnet for Claude Code's. Pick either in `keyser setup`.");
  return 0;
}

/**
 * `keyser login claude`: keyser's own browser sign-in with a Claude plan. It opens claude.ai, the user approves, and pastes
 * back the authorization code Anthropic shows. keyser keeps the resulting tokens in ~/.keyser/claude.json and calls the
 * Anthropic API with them. Returns the exit code.
 */
export async function signInWithClaude(): Promise<number> {
  if (!interactive()) {
    note("Signing in to Claude needs a terminal to paste the authorization code into. Run `keyser login claude` in one.");
    return 1;
  }
  // `--debug` (or KEYSER_DEBUG=1) prints each step of the sign-in with every code and token hidden, to send when it fails.
  const debug = process.argv.includes("--debug") || Boolean(process.env.KEYSER_DEBUG?.trim());
  let session;
  try {
    session = await claudeLogin({
      ...(debug ? { debug: (line: string) => note(`[debug] ${line}`) } : {}),
      open: (url) => {
        note(`Open this address in your browser to sign in with your Claude plan:\n\n${url}\n`);
        try {
          Bun.spawn(browserCommand(url), { stdout: "ignore", stderr: "ignore" }).unref();
        } catch {
          // No browser opener here. The address above still works.
        }
      },
      prompt: async () => (await ask("After you approve, Claude shows an authorization code. Paste it here and press Enter: ")) ?? "",
    });
  } catch (err) {
    if (debug || !(err instanceof Error) || !err.message.startsWith("Anthropic rejected")) throw err;
    throw new Error(`${err.message}\nTo see what was sent and returned, with codes and tokens hidden, run: keyser login claude --debug`);
  }
  const plan = session.subscriptionType ? ` (${session.subscriptionType})` : "";
  note(`Signed in to Claude${plan}. Use --model claude/sonnet; model calls are paid from this Claude plan.`);
  return 0;
}

/** Opens the browser for a ChatGPT sign-in and waits for it to finish. Returns the exit code. */
export async function signInWithChatgpt(): Promise<number> {
  // `--debug` (or KEYSER_DEBUG=1) prints each step of the sign-in with every code and token hidden, to send when it fails.
  const debug = process.argv.includes("--debug") || Boolean(process.env.KEYSER_DEBUG?.trim());
  let session;
  try {
    session = await login({
      ...(debug ? { debug: (line: string) => note(`[debug] ${line}`) } : {}),
      open: (url, attempt) => {
        if (attempt > 1) note("\nOpenAI refused the first code of the new registration, which its sign-in flow allows for. Confirming once more with the registration it issued.");
        note(`Open this address in your browser to sign in with ChatGPT:\n\n${url}\n\nWaiting for the sign-in to finish...`);
        try {
          Bun.spawn(browserCommand(url), { stdout: "ignore", stderr: "ignore" }).unref();
        } catch {
          // No browser opener here. The address above still works.
        }
      },
    });
  } catch (err) {
    if (debug || !(err instanceof Error) || !err.message.startsWith("OpenAI rejected")) throw err;
    throw new Error(`${err.message}\nTo see what was sent and returned, with codes and tokens hidden, run: keyser login chatgpt --debug`);
  }
  const who = session.tokens?.email ? ` as ${session.tokens.email}` : "";
  if (!planUsageGranted(session)) {
    process.stderr.write(`Signed in${who}, but plan usage was not approved, so model calls cannot be paid from the plan. Run the login again and allow it, or use an API key.\n`);
    return 1;
  }
  process.stderr.write(`Signed in${who}. Model calls with --model chatgpt/<model> are paid from this ChatGPT plan.\n`);
  return 0;
}

/**
 * Saves a provider's key and asks the provider whether it accepts it, so a mistyped or half-pasted key is caught now
 * and not as a failed first message. A rejected key is removed and asked for again. A provider that cannot be reached
 * is not a rejected key, so the key stays.
 */
export async function saveCheckedKey(name: string, entry: ProviderEntry, tries = 3): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    const saved: string[] = [];
    const code = await saveKeyFromInput(name, name, (line) => saved.push(line));
    if (code !== 0) return code;
    const rejected = await keyRejected(name, entry);
    if (!rejected) {
      process.stderr.write(saved.join(""));
      return 0;
    }
    saveKey(name, undefined);
    process.stderr.write(`${name} did not accept that key, so it was not saved. It answered: ${rejected}\n`);
    if (!interactive() || attempt >= tries) throw new UsageError(`No working key was saved. Check the key where you got it, then run \`keyser login ${name}\` again.`);
  }
}

/** The provider's own words when it refuses the saved key, or undefined when it accepts it or cannot be asked. */
export async function keyRejected(name: string, entry: ProviderEntry): Promise<string | undefined> {
  try {
    await listModels(entry, resolveCredentials(name, entry), 10_000);
    return undefined;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return /^HTTP 40[13] /.test(message) ? (/"message":\s*"([^"]+)"/.exec(message)?.[1] ?? message.slice(0, 160)) : undefined;
  }
}

/** Reads a key without showing it, and saves it. The key comes from input, never from an argument, so it stays out of shell history and process lists. */
export async function saveKeyFromInput(name: string, shown = name, say: (line: string) => void = (line) => process.stderr.write(line)): Promise<number> {
  let key = await askHidden(`Paste the API key for ${shown} and press Enter (input is hidden): `);
  // An empty answer in a terminal is usually a stray Enter, so ask again instead of stopping.
  for (let tries = 1; key === "" && interactive() && tries < 3; tries++) {
    key = await askHidden("No key arrived. Paste it and press Enter, or press Ctrl+C to stop: ");
  }
  if (!key) throw new UsageError(`No key was given. Run \`keyser login ${name}\` to try again.`);
  say(`Saved the key for ${shown} in ${saveKey(name, key)}.\n`);
  return 0;
}
