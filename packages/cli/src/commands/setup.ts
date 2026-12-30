// `ah setup`: the first-run steps. Pick a provider, sign in, pick a default model, and prove it answers.
import { loadBuiltinProfiles } from "@agent-harness/core/profile.ts";
import { createProvider } from "@agent-harness/core/providers/index.ts";
import { accessToken } from "@agent-harness/core/auth/chatgpt.ts";
import { loadProviders, resolveCredentials, resolveModel, type ProviderEntry } from "@agent-harness/core/providers/registry.ts";
import { saveUserSetting } from "../config/settings.ts";
import { ask, choose } from "../input.ts";
import { listModels } from "../models.ts";
import { providerStatus, saveKeyFromInput, signInWithChatgpt } from "./accounts.ts";

const say = (text: string) => process.stderr.write(text + "\n");
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1)[:/]/;
/** How many models to print before asking the user to type a name. */
const SHOWN = 30;

/** Sends one tiny request, so a wrong key or model name shows up now and not in the middle of a task. */
export async function testModel(model: string, timeoutMs = 60_000): Promise<string> {
  const providers = loadProviders();
  const target = resolveModel(model, loadBuiltinProfiles(), providers);
  const creds = resolveCredentials(target.provider, target.entry);
  const provider = createProvider(target.model, target.profile, {
    baseUrl: creds.baseUrl,
    apiKey: creds.apiKey,
    ...(creds.source === "sign-in" ? { token: () => accessToken() } : {}),
  });
  const response = await provider.complete(
    { system: "You are a connection test.", tools: [], messages: [{ role: "user", text: "Reply with the single word: ready" }] },
    { signal: AbortSignal.timeout(timeoutMs) },
  );
  return response.message.text.trim();
}

/** A local server counts as usable only when it answers. */
async function localServerUp(entry: ProviderEntry): Promise<boolean> {
  try {
    await listModels(entry, { baseUrl: entry.baseUrl, source: "not needed" }, 1500);
    return true;
  } catch {
    return false;
  }
}

export async function setup(): Promise<number> {
  const providers = loadProviders();
  say("Setting up ah. Press Enter to take the first choice in any list.\n");

  // Step 1: the provider. Those that can be used right now come first.
  const rows = await Promise.all(Object.entries(providers).map(async ([id, entry]) => {
    const status = providerStatus(id, entry);
    const local = !entry.keyEnv && !entry.auth && LOCAL.test(entry.baseUrl ?? "");
    const up = local ? await localServerUp(entry) : false;
    return { id, entry, ready: local ? up : status.ready, text: local ? (up ? "running on this machine" : "local server, not running") : status.text };
  }));
  rows.sort((a, b) => Number(b.ready) - Number(a.ready));
  say("1. Which provider should ah use?");
  rows.forEach((r, i) => say(`${String(i + 1).padStart(4)}  ${r.id.padEnd(18)} ${r.text}`));
  const providerId = await choose(`Provider [1-${rows.length}]: `, rows.map((r) => r.id));
  const row = rows.find((r) => r.id === providerId);
  if (!row) {
    say(providerId === undefined ? "Setup stopped." : `There is no provider called "${providerId}".`);
    return 1;
  }

  // Step 2: the key or the sign-in, only when it is missing.
  if (!providerStatus(row.id, row.entry).ready) {
    say(`\n2. Sign in to ${row.id}.`);
    const code = row.entry.auth === "chatgpt" ? await signInWithChatgpt() : await saveKeyFromInput(row.id);
    if (code !== 0) return code;
  } else {
    say(`\n2. ${row.id} is ready: ${row.text}.`);
  }

  // Step 3: the model. The provider is asked what it serves; if it will not say, the name is typed.
  say("\n3. Which model should be the default?");
  let ids: string[] = [];
  try {
    ids = await listModels(row.entry, resolveCredentials(row.id, row.entry));
  } catch (err) {
    say(`   ${row.id} did not list its models (${err instanceof Error ? err.message : String(err)}).`);
  }
  let modelId: string | undefined;
  if (ids.length) {
    ids.slice(0, SHOWN).forEach((id, i) => say(`${String(i + 1).padStart(4)}  ${id}`));
    if (ids.length > SHOWN) say(`      and ${ids.length - SHOWN} more. \`ah models ${row.id}\` lists them all; type any name.`);
    modelId = await choose(`Model [1-${Math.min(ids.length, SHOWN)}, or a name]: `, ids.slice(0, SHOWN));
  } else {
    modelId = await ask("Model name: ");
  }
  if (!modelId) {
    say("Setup stopped: no model was chosen.");
    return 1;
  }
  const model = `${row.id}/${modelId}`;

  // Step 4: one real request.
  say(`\n4. Testing ${model}...`);
  try {
    const reply = await testModel(model);
    say(`   It answered: ${reply.slice(0, 80) || "(an empty reply)"}`);
  } catch (err) {
    say(`   The test failed: ${err instanceof Error ? err.message : String(err)}`);
    const keep = await ask("Save this model anyway? [y/N]: ");
    if (!keep || !/^y/i.test(keep)) {
      say("Nothing was saved. Run `ah setup` to try again.");
      return 1;
    }
  }

  const path = saveUserSetting("model", model);
  say(`\nSaved ${model} as your default in ${path}.`);
  say("Run `ah` in a project to start, or `ah init` to write an AGENTS.md for it.");
  return 0;
}
