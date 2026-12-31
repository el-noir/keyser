// `keyser serve account`: what an app needs outside any conversation. Providers and keys, models, past conversations
// and settings, all read from and saved to the same places the terminal uses.
import type { AccountMethods, ProviderRow } from "@agent-harness/protocol/messages.ts";
import { loadProviders, resolveCredentials, saveKey } from "@agent-harness/core/providers/registry.ts";
import { keyRejected, providerStatus, signInWithChatgpt } from "../commands/accounts.ts";
import { savedSettingRows } from "../commands/chat.ts";
import { KEY_PAGES, TWINS, explain } from "../commands/onboard.ts";
import { LOCAL, NAMES, localServerUp, testModel } from "../commands/setup.ts";
import { SETTING_KEYS, loadSettings, saveUserSetting, type SettingKey } from "../config/settings.ts";
import { checkModelName, effortsFor, listFailure, listModels } from "../providers/models.ts";
import { listSessions } from "../session/store.ts";
import { serve } from "./wire.ts";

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
    if (entry.auth === "chatgpt") return { id, name, ready: status.ready, note: status.ready ? status.text : "sign in with your browser", signIn: "browser" };
    // A plan sign-in made in the terminal is listed once it works. It is not offered here.
    if (entry.auth) return status.ready ? { id, name, ready: true, note: status.text, signIn: "none" } : undefined;
    return { id, name, ready: status.ready, note: status.ready ? status.text.replace("by keyser login", "on this computer") : "needs an API key", signIn: entry.keyEnv ? "key" : "none", ...(KEY_PAGES[id] ? { keyPage: `https://${KEY_PAGES[id]}` } : {}) };
  }));
  return rows.filter((r): r is ProviderRow => Boolean(r)).sort((a, b) => Number(b.ready) - Number(a.ready));
}

export async function serveAccount(version: string): Promise<number> {
  const wire = serve<AccountMethods>({
    state: async () => ({ version, model: loadSettings(process.cwd()).values.model, providers: await providerRows() }),
    saveKey: async ({ provider: id, key }) => {
      const entry = provider(id);
      if (!entry.keyEnv) throw new Error(`${id} needs no key.`);
      if (!key.trim()) throw new Error("Paste the key first.");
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
    signIn: async ({ provider: id }) => {
      if (provider(id).auth !== "chatgpt") throw new Error(`${id} is not signed in to from here.`);
      if ((await signInWithChatgpt()) !== 0) throw new Error("You are signed in, but use of the plan was not allowed. Sign in again and allow it, or use an API key.");
      return null;
    },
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
  });
  await wire.closed;
  return 0;
}
