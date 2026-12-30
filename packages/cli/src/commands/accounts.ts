// `ah providers`, `ah login` and `ah logout`: saved keys and the ChatGPT sign-in.
import { loadSession, login, logout, planUsageGranted } from "@agent-harness/core/auth/chatgpt.ts";
import { loadProviders, resolveCredentials, saveKey } from "@agent-harness/core/providers/registry.ts";
import { UsageError } from "../usage.ts";

export async function accounts(command: "providers" | "login" | "logout", name: string | undefined): Promise<number> {
  const providers = loadProviders();
  if (command === "providers") {
    for (const [id, entry] of Object.entries(providers)) {
      const c = resolveCredentials(id, entry);
      const session = entry.auth ? loadSession() : undefined;
      const key = session ? (session.tokens ? `signed in${session.tokens.email ? ` as ${session.tokens.email}` : ""}${planUsageGranted(session) ? "" : ", plan usage not approved"}` : "not signed in (ah login chatgpt)")
        : c.source === "environment" ? `key from ${entry.keyEnv}` : c.source === "saved" ? "key saved by ah login" : c.source === "not needed" ? "no key needed" : `no key (${entry.keyEnv})`;
      process.stdout.write(`${id.padEnd(12)} ${entry.wire.padEnd(10)} ${key}\n`);
    }
    return 0;
  }
  if (!name || !providers[name]) throw new UsageError(`Name a provider: ${Object.keys(providers).join(", ")}.`);
  if (providers[name].auth === "chatgpt") {
    if (command === "logout") {
      const confirmed = await logout();
      process.stderr.write(confirmed ? "Signed out of ChatGPT.\n" : "Local tokens were removed, but OpenAI did not confirm the sign-out. You can disconnect the app in ChatGPT Settings.\n");
      return 0;
    }
    const session = await login({
      open: (url) => {
        process.stderr.write(`Open this address in your browser to sign in with ChatGPT:\n\n${url}\n\nWaiting for the sign-in to finish...\n`);
        const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
        try {
          Bun.spawn([opener, url], { stdout: "ignore", stderr: "ignore" }).unref();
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
  if (command === "logout") {
    saveKey(name, undefined);
    process.stderr.write(`Removed the saved key for ${name}.\n`);
    return 0;
  }
  if (!providers[name].keyEnv) throw new UsageError(`${name} needs no key.`);
  // The key comes from stdin, never from an argument, so it stays out of shell history and process lists.
  const tty = process.stdin.isTTY;
  if (tty) {
    process.stderr.write(`Paste the API key for ${name} and press Enter (input is hidden): `);
    process.stdin.setRawMode(true);
  }
  let key = "";
  for await (const chunk of process.stdin) {
    key += String(chunk);
    if (/[\r\n\u0003\u0004]/.test(key)) break;
  }
  if (tty) {
    process.stdin.setRawMode(false);
    process.stderr.write("\n");
  }
  process.stdin.pause();
  if (key.includes("\u0003")) return 130;
  key = key.replace(/[\r\n\u0004]/g, "").trim();
  if (!key) throw new UsageError("No key was given.");
  process.stderr.write(`Saved the key for ${name} in ${saveKey(name, key)}.\n`);
  return 0;
}
