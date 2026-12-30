// `ah providers`, `ah login` and `ah logout`: saved keys and the ChatGPT sign-in.
import { loadSession, login, logout, planUsageGranted } from "@agent-harness/core/auth/chatgpt.ts";
import { loadProviders, resolveCredentials, saveKey, type ProviderEntry } from "@agent-harness/core/providers/registry.ts";
import { askHidden, interactive } from "../input.ts";
import { UsageError } from "../usage.ts";

/** One provider's sign-in state in words, and whether it can be used as it is. */
export function providerStatus(id: string, entry: ProviderEntry): { ready: boolean; text: string } {
  const c = resolveCredentials(id, entry);
  if (entry.auth) {
    const session = loadSession();
    if (!session?.tokens) return { ready: false, text: "not signed in (ah login chatgpt)" };
    const granted = planUsageGranted(session);
    return { ready: granted, text: `signed in${session.tokens.email ? ` as ${session.tokens.email}` : ""}${granted ? "" : ", plan usage not approved"}` };
  }
  if (c.source === "environment") return { ready: true, text: `key from ${entry.keyEnv}` };
  if (c.source === "saved") return { ready: true, text: "key saved by ah login" };
  if (c.source === "not needed") return { ready: true, text: "no key needed" };
  return { ready: false, text: `no key (${entry.keyEnv})` };
}

export async function accounts(command: "providers" | "login" | "logout", name: string | undefined): Promise<number> {
  const providers = loadProviders();
  if (command === "providers") {
    for (const [id, entry] of Object.entries(providers)) process.stdout.write(`${id.padEnd(12)} ${entry.wire.padEnd(10)} ${providerStatus(id, entry).text}\n`);
    return 0;
  }
  const entry = name ? providers[name] : undefined;
  if (!name || !entry) throw new UsageError(`Name a provider: ${Object.keys(providers).join(", ")}.`);
  if (entry.auth === "chatgpt") {
    if (command === "login") return signInWithChatgpt();
    const confirmed = await logout();
    process.stderr.write(confirmed ? "Signed out of ChatGPT.\n" : "Local tokens were removed, but OpenAI did not confirm the sign-out. You can disconnect the app in ChatGPT Settings.\n");
    return 0;
  }
  if (command === "logout") {
    saveKey(name, undefined);
    process.stderr.write(`Removed the saved key for ${name}.\n`);
    return 0;
  }
  if (!entry.keyEnv) throw new UsageError(`${name} needs no key.`);
  return saveKeyFromInput(name);
}

/**
 * The command that opens an address in the default browser. On Windows, `explorer` opens a folder window for an
 * address with a query string, and `cmd /c start` cuts it at the first `&`; the URL handler takes it whole.
 */
export function browserCommand(url: string, platform: string = process.platform): string[] {
  if (platform === "win32") return ["rundll32", "url.dll,FileProtocolHandler", url];
  return [platform === "darwin" ? "open" : "xdg-open", url];
}

/** Opens the browser for a ChatGPT sign-in and waits for it to finish. Returns the exit code. */
export async function signInWithChatgpt(): Promise<number> {
  const session = await login({
    open: (url) => {
      process.stderr.write(`Open this address in your browser to sign in with ChatGPT:\n\n${url}\n\nWaiting for the sign-in to finish...\n`);
      try {
        Bun.spawn(browserCommand(url), { stdout: "ignore", stderr: "ignore" }).unref();
      } catch {
        // No browser opener here. The address above still works.
      }
    },
  });
  const who = session.tokens?.email ? ` as ${session.tokens.email}` : "";
  if (!planUsageGranted(session)) {
    process.stderr.write(`Signed in${who}, but plan usage was not approved, so model calls cannot be paid from the plan. Run the login again and allow it, or use an API key.\n`);
    return 1;
  }
  process.stderr.write(`Signed in${who}. Model calls with --model chatgpt/<model> are paid from this ChatGPT plan.\n`);
  return 0;
}

/** Reads a key without showing it, and saves it. The key comes from input, never from an argument, so it stays out of shell history and process lists. */
export async function saveKeyFromInput(name: string): Promise<number> {
  let key = await askHidden(`Paste the API key for ${name} and press Enter (input is hidden): `);
  // An empty answer in a terminal is usually a stray Enter, so ask again instead of stopping.
  for (let tries = 1; key === "" && interactive() && tries < 3; tries++) {
    key = await askHidden("No key arrived. Paste it and press Enter, or press Ctrl+C to stop: ");
  }
  if (!key) throw new UsageError(`No key was given. Run \`ah login ${name}\` to try again.`);
  process.stderr.write(`Saved the key for ${name} in ${saveKey(name, key)}.\n`);
  return 0;
}
