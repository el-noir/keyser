// `keyser serve account`: what an app needs outside any conversation. Providers and keys, models, past conversations
// and settings, all read from and saved to the same places the terminal uses.
import type { AccountEvent, AccountMethods, ProviderRow } from "@agent-harness/protocol/messages.ts";
import { loadProviders, resolveCredentials, saveKey } from "@agent-harness/core/providers/registry.ts";
import { keyRejected, providerStatus } from "../commands/accounts.ts";
import { savedSettingRows } from "../commands/chat.ts";
import { KEY_PAGES, TWINS, explain } from "../commands/onboard.ts";
import { LOCAL, NAMES, localServerUp, testModel } from "../commands/setup.ts";
import { SETTING_KEYS, loadSettings, saveUserSetting, userSettingsFile, type SettingKey } from "../config/settings.ts";
import { checkModelName, effortsFor, listFailure, listModels } from "../providers/models.ts";
import { loadSession as loadClaudeSession } from "@agent-harness/core/auth/claude.ts";
import { listSessions } from "../session/store.ts";
import { damaged, keysFile, putAside, trouble } from "./damaged.ts";
import { commandState, installCommand, removeCommand } from "../commands/update.ts";
import { updateState } from "../update/release.ts";
import { CLAUDE_ABOUT, SignIns } from "./signin.ts";
import { serve, type Wire } from "./wire.ts";

/** Names as their makers write them. The terminal uses the ids, because people type them there. */
const TITLES: Record<string, string> = {
  anthropic: "Anthropic (Claude)", openai: "OpenAI (GPT)", chatgpt: "ChatGPT plan", claude: "Claude plan", gemini: "Google Gemini", openrouter: "OpenRouter", deepseek: "DeepSeek", groq: "Groq", xai: "xAI (Grok)",
  mistral: "Mistral", together: "Together AI", fireworks: "Fireworks", cerebras: "Cerebras", ollama: "Ollama", lmstudio: "LM Studio",
};

const provider = (id: string) => {
  const entry = loadProviders()[id];
  if (!entry) throw new Error(`There is no provider "${id}".`);
  return entry;
};

async function providerRows(): Promise<ProviderRow[]> {
  const rows = await Promise.all(Object.entries(loadProviders()).filter(([id]) => !TWINS.includes(id)).map(async ([id, entry]): Promise<ProviderRow | undefined> => {
    const status = providerStatus(id, entry);
    const name = TITLES[id] ?? NAMES[id] ?? id;
    if (!entry.keyEnv && !entry.auth && LOCAL.test(entry.baseUrl ?? "")) {
      const up = await localServerUp(entry);
      return { id, name, ready: up, note: up ? "running on this computer" : "local server, not running", signIn: "none" };
    }
    if (entry.auth === "chatgpt") return { id, name, ready: status.ready, plan: true, note: status.ready ? status.text : "sign in with your ChatGPT plan", signIn: status.ready ? "none" : "browser" };
    if (entry.auth === "claude") {
      // Signing in here is keyser's own browser sign-in, as in the terminal. A sign-in found in Claude Code works too, but it
      // is said so, it is not ours to undo, and the person can still sign in themselves.
      const borrowed = status.ready && loadClaudeSession()?.source !== "keyser";
      const note = !status.ready ? "sign in with your Claude plan" : borrowed ? "using the sign-in from Claude Code on this computer" : status.text;
      return { id, name, ready: status.ready, needsCode: true, about: CLAUDE_ABOUT, note, signIn: status.ready && !borrowed ? "none" : "browser", ...(borrowed ? { borrowedFrom: "Claude Code" } : { plan: true }) };
    }
    if (entry.auth) return status.ready ? { id, name, ready: true, note: status.text, signIn: "none" } : undefined;
    return { id, name, ready: status.ready, note: status.ready ? status.text.replace("by keyser login", "on this computer") : "needs an API key", signIn: entry.keyEnv ? "key" : "none", ...(KEY_PAGES[id] ? { keyPage: `https://${KEY_PAGES[id]}` } : {}) };
  }));
  return rows.filter((r): r is ProviderRow => Boolean(r)).sort((a, b) => Number(b.ready) - Number(a.ready));
}

export async function serveAccount(version: string): Promise<number> {
  let send: (event: AccountEvent) => void = () => {};
  const signIns = new SignIns((url) => send({ type: "browser", url }));
  const wire: Wire<AccountEvent> = serve<AccountMethods, AccountEvent>({
    state: async () => {
      const wrong = trouble();
      return { version, model: damaged(userSettingsFile()) ? undefined : loadSettings(process.cwd()).values.model, providers: await providerRows(), ...(wrong ? { trouble: wrong } : {}) };
    },
    saveKey: async ({ provider: id, key }) => {
      const entry = provider(id);
      if (!entry.keyEnv) throw new Error(`${id} needs no key.`);
      if (!key.trim()) throw new Error("Paste the key first.");
      putAside(keysFile());
      const before = resolveCredentials(id, entry);
      saveKey(id, key.trim());
      const rejected = await keyRejected(id, entry);
      if (rejected) {
        // A key that worked before is not lost to a mistyped new one.
        saveKey(id, before.source === "saved" ? before.apiKey : undefined);
        throw new Error(`${TITLES[id] ?? NAMES[id] ?? id} did not accept that key, so it was not saved. It said: ${rejected}`);
      }
      return null;
    },
    removeKey: ({ provider: id }) => {
      provider(id);
      saveKey(id, undefined);
      return null;
    },
    signIn: ({ provider: id }) => signIns.start(id),
    submitCode: ({ code }) => signIns.submitCode(code),
    cancelSignIn: () => signIns.cancel(),
    signOut: ({ provider: id }) => signIns.signOut(id),
    models: async ({ provider: id }) => {
      const entry = provider(id);
      const creds = resolveCredentials(id, entry);
      try {
        return await listModels(entry, creds);
      } catch (e) {
        throw new Error(listFailure(id, entry, creds, e));
      }
    },
    useModel: async ({ model, untested }) => {
      checkModelName(model);
      if (!untested) {
        try {
          await testModel(model, 30_000);
        } catch (e) {
          const { what, fix } = explain(e, model.split("/")[0]!, model.slice(model.indexOf("/") + 1));
          throw new Error(`${what} ${fix}`);
        }
      }
      putAside(userSettingsFile());
      saveUserSetting("model", model);
      const effort = loadSettings(process.cwd()).values.effort;
      if (effort && !effortsFor(model).levels.includes(effort)) saveUserSetting("effort", undefined);
      return null;
    },
    chats: ({ folder }) => listSessions(folder).slice(0, 200).map(({ id, title, updated }) => ({ id, title, updated })),
    settings: ({ folder }) => savedSettingRows(folder),
    saveSetting: ({ key, value }) => {
      if (!SETTING_KEYS.includes(key as SettingKey)) throw new Error(`There is no setting "${key}".`);
      saveUserSetting(key as SettingKey, value ?? undefined);
      return null;
    },
    update: ({ fresh }) => updateState(version, { fresh }),
    command: ({ do: what }) => (what === "install" ? installCommand(version) : what === "remove" ? removeCommand() : commandState()),
  });
  send = (event) => wire.emit(event);
  await wire.closed;
  signIns.cancel();
  return 0;
}
