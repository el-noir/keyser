// First-time setup in a terminal: one screen with a rail of steps, a way back from every step, errors that say what
// to do, and a first task to start on. `setup.ts` keeps the numbered version for piped input.
import { readdirSync } from "node:fs";
import { createSandbox, holdsNetwork } from "@agent-harness/core/sandbox/sandbox.ts";
import { loadProviders, resolveCredentials, saveKey, type ProviderEntry } from "@agent-harness/core/providers/registry.ts";
import { modeChoices } from "@agent-harness/tui/session/approvals.ts";
import { setMotion, wantsMotion } from "@agent-harness/tui/style/motion.ts";
import { EFFORT_HELP } from "@agent-harness/tui/session/slash.ts";
import { bold, dim, setTheme } from "@agent-harness/tui/style/theme.ts";
import { BACK, Wizard } from "@agent-harness/tui/setup/wizard.ts";
import { CLAUDE_CODE, CLAUDE_CODE_CHOICES, CLAUDE_CODE_MODELS, claudeCodeStatus } from "../providers/claudecode.ts";
import { loadSettings, saveUserSetting } from "../config/settings.ts";
import { effortsFor, listModels } from "../providers/models.ts";
import { keyRejected, providerStatus, signInWithChatgpt, signInWithClaude, signInWithClaudeCode } from "./accounts.ts";
import { LOCAL, NAMES, NOTES, localServerUp, testModel } from "./setup.ts";

/** Where each provider hands out keys, said under the key question. */
export const KEY_PAGES: Record<string, string> = {
  anthropic: "console.anthropic.com/settings/keys",
  openai: "platform.openai.com/api-keys",
  "openai-responses": "platform.openai.com/api-keys",
  gemini: "aistudio.google.com/apikey",
  google: "aistudio.google.com/apikey",
  openrouter: "openrouter.ai/keys",
  deepseek: "platform.deepseek.com/api_keys",
  groq: "console.groq.com/keys",
  xai: "console.x.ai",
  mistral: "console.mistral.ai/api-keys",
  together: "api.together.ai/settings/api-keys",
  fireworks: "fireworks.ai/account/api-keys",
  cerebras: "cloud.cerebras.ai",
};

/** A failure in plain words, with the next thing to try. `what` never repeats a key. */
export function explain(err: unknown, provider: string, model?: string): { what: string; fix: string } {
  const message = err instanceof Error ? err.message : String(err);
  const said = /"message":\s*"([^"]+)"/.exec(message)?.[1];
  const tail = said ? ` It said: ${said.slice(0, 140)}` : "";
  if (/HTTP 40[13]\b/.test(message)) return { what: `${provider} refused the key.${tail}`, fix: "Sign in again with a fresh key, or pick another provider." };
  if (/HTTP 404\b/.test(message)) return { what: `${provider} does not know ${model ? `the model ${model}` : "that address"}.${tail}`, fix: "Pick another model from the list." };
  if (/HTTP 402\b|insufficient|quota|credit|billing/i.test(message)) return { what: `${provider} says this account has no credit left.${tail}`, fix: "Add credit where you got the key, or pick another provider." };
  if (/HTTP 429\b/.test(message)) return { what: `${provider} is limiting requests right now.${tail}`, fix: "Wait a moment and try again." };
  if (/HTTP 5\d\d\b/.test(message)) return { what: `${provider} had a problem on its side.${tail}`, fix: "Try again in a moment. Nothing is wrong with your setup." };
  if (/timed? ?out|TimeoutError|aborted/i.test(message)) return { what: `${provider} did not answer in time.`, fix: "Check your connection, then try again." };
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed|Unable to connect|No connection to|connection to \S+ dropped|network|certificate/i.test(message)) return { what: `keyser could not reach ${provider}.`, fix: "Check your connection, VPN or proxy, then try again." };
  return { what: `${provider} answered with an error: ${message.replace(/\s+/g, " ").slice(0, 200)}`, fix: "Try again, or pick another model." };
}

/** Things worth asking for first. The words are sent as the first message of the session. */
export function firstTasks(cwd: string): { value: string; label: string; description: string }[] {
  let files: string[] = [];
  try {
    files = readdirSync(cwd).filter((name) => !name.startsWith("."));
  } catch {}
  const own = { value: "", label: "I will type my own", description: "open the session and wait" };
  if (!files.length) return [{ value: "Make a small command line program in this empty folder that prints a greeting, with one test for it. Use whatever language is installed here, and run the test.", label: "Build something small here", description: "this folder is empty: a tiny program and its test" }, own];
  return [
    { value: "Read this project and tell me in a few lines what it is, how it is laid out and how to run it and its tests. Change nothing.", label: "Show me around this project", description: "reads, changes nothing" },
    { value: "Run this project's tests. If any fail, find the cause, fix it and show the tests passing. If they all pass, say so and suggest one test worth adding.", label: "Run the tests and fix what fails", description: "ends with a proof receipt" },
    { value: "Look through this project for one real bug or rough edge that is small and safe to fix. Tell me what it is before you change anything.", label: "Find something worth fixing", description: "asks before it changes anything" },
    own,
  ];
}

/** Second names for a provider already in the list. They still work everywhere else; the list is shorter without them. */
export const TWINS = ["google", "openai-responses"];

/** What is said beside a provider: that it is ready, or the one thing it needs. */
function about(row: { id: string; entry: ProviderEntry; ready: boolean; text: string }): string {
  if (row.ready) return `ready · ${row.text}`;
  if (row.id === CLAUDE_CODE) return NOTES[row.id]!;
  if (row.entry.auth) return NOTES[row.id] ?? "sign in with your browser";
  if (!row.entry.keyEnv) return row.text;
  return NOTES[row.id] ?? "needs an API key";
}

const STEPS = ["Provider", "Sign in", "Model", "Effort", "Permissions", "First task"];

export interface SetupResult {
  code: number;
  /** What the user chose to start with, when they chose something. */
  firstTask?: string;
}

/** The setup screen. `offerTask` is false for a plain `keyser setup`, which does not open a session afterwards. */
export async function onboard(offerTask: boolean): Promise<SetupResult> {
  setMotion(wantsMotion(process.env, true, loadSettings(process.cwd()).values.animations !== "off"));
  setTheme(loadSettings(process.cwd()).values.theme);
  const providers = loadProviders();
  const steps = offerTask ? STEPS : STEPS.slice(0, -1);
  const w = new Wizard(steps);
  type Row = { id: string; entry: ProviderEntry; ready: boolean; text: string };
  const loadRows = async (): Promise<Row[]> => {
    const rows: Row[] = await Promise.all(Object.entries(providers).filter(([id]) => !TWINS.includes(id)).map(async ([id, entry]) => {
      const status = providerStatus(id, entry);
      const local = !entry.keyEnv && !entry.auth && LOCAL.test(entry.baseUrl ?? "");
      const up = local ? await localServerUp(entry) : false;
      return { id, entry, ready: local ? up : status.ready, text: local ? (up ? "running on this machine" : "local server, not running") : status.text };
    }));
    const cc = claudeCodeStatus();
    rows.push({ id: CLAUDE_CODE, entry: { wire: "anthropic" } as ProviderEntry, ready: cc.signedIn, text: cc.text });
    return rows.sort((a, b) => Number(b.ready) - Number(a.ready));
  };

  let row: Row | undefined;
  let model = "";
  let models: string[] | undefined;
  let trouble: { what: string; fix?: string } | undefined;
  let task: string | undefined;
  /** Which way the user is moving, so a step with nothing to ask is passed over in both directions. */
  let forward = true;
  const stop = (reason = "Setup stopped. Nothing else was changed; run `keyser setup` to pick it up again."): SetupResult => {
    w.stop(reason);
    return { code: 1 };
  };
  const step = (name: string) => steps.indexOf(name);
  const move = (to: number) => {
    forward = to > w.at;
    w.go(to);
  };

  for (;;) {
    const error = trouble;
    trouble = undefined;
    switch (steps[w.at]) {
      case "Provider": {
        const rows = await w.busy("Looking at what is already signed in", loadRows());
        const ready = rows.filter((r) => r.ready).length;
        const chosen = await w.pick("Which AI provider should keyser use?", rows.map((r) => ({ value: r.id, label: NAMES[r.id] ?? r.id, description: about(r) })), {
          back: false,
          note: ready ? `${ready} ${ready === 1 ? "is" : "are"} ready to use now and listed first. You can add more later with keyser login.` : "Pick one and the next step signs you in. You can add more later with keyser login.",
          ...(error ? { error } : {}),
        });
        if (chosen === undefined || chosen === BACK) return stop();
        row = rows.find((r) => r.id === chosen)!;
        models = undefined;
        w.answer(NAMES[row.id] ?? row.id);
        move(w.at + 1);
        break;
      }
      case "Sign in": {
        if (!row) return stop();
        const status = row.id === CLAUDE_CODE ? { ready: claudeCodeStatus().signedIn, text: claudeCodeStatus().text } : row.entry.keyEnv || row.entry.auth ? providerStatus(row.id, row.entry) : { ready: row.ready, text: row.text };
        if (status.ready) {
          // Nothing to ask. Going back passes over it as well.
          if (!forward) {
            move(step("Provider"));
            break;
          }
          w.answer(status.text);
          move(w.at + 1);
          break;
        }
        if (row.id === CLAUDE_CODE || row.entry.auth) {
          const id = row.id;
          const auth = row.entry.auth;
          let code = 1;
          try {
            code = await w.outside(`Signing in to ${NAMES[id] ?? id}. Follow the steps below.`, () => (id === CLAUDE_CODE ? signInWithClaudeCode(false) : auth === "chatgpt" ? signInWithChatgpt() : signInWithClaude()));
          } catch (err) {
            trouble = explain(err, id);
          }
          if (code !== 0) {
            trouble ??= { what: `The sign-in to ${id} did not finish.`, fix: "Pick it again to retry, or choose another provider." };
            move(step("Provider"));
            break;
          }
          w.answer("signed in");
          move(w.at + 1);
          break;
        }
        if (!row.entry.keyEnv) {
          trouble = { what: `${row.id} is a local server and it is not running.`, fix: "Start it and pick it again, or choose another provider." };
          move(step("Provider"));
          break;
        }
        const page = KEY_PAGES[row.id];
        const key = await w.type(`Paste your ${row.id} API key`, {
          secret: true,
          placeholder: "paste the key here",
          note: `${page ? `Get one at ${page}. ` : ""}It is saved on this computer only, in your keyser folder, and sent to ${row.id} and nowhere else.`,
          ...(error ? { error } : {}),
        });
        if (key === undefined) return stop();
        if (key === BACK) {
          move(step("Provider"));
          break;
        }
        saveKey(row.id, key);
        const rejected = await w.busy(`Checking the key with ${row.id}`, keyRejected(row.id, row.entry));
        if (rejected) {
          saveKey(row.id, undefined);
          trouble = { what: `${row.id} did not accept that key, so it was not saved. It said: ${rejected}`, fix: `Copy the whole key again${page ? ` from ${page}` : ""} and paste it, or press Esc to pick another provider.` };
          break;
        }
        w.answer("key accepted and saved");
        move(w.at + 1);
        break;
      }
      case "Model": {
        if (!row) return stop();
        const viaClaudeCode = row.id === CLAUDE_CODE;
        let listTrouble: { what: string; fix?: string } | undefined;
        if (!models) {
          try {
            models = viaClaudeCode ? CLAUDE_CODE_MODELS : await w.busy(`Asking ${row.id} which models it has`, listModels(row.entry, resolveCredentials(row.id, row.entry)));
          } catch (err) {
            models = [];
            listTrouble = { what: `${row.id} would not list its models.`, fix: "Type the model's name as the provider writes it." };
          }
        }
        const chosen = models.length
          ? await w.pick("Which model should be your default?", models.map((id) => ({ value: id, label: id, ...(viaClaudeCode ? { description: CLAUDE_CODE_CHOICES.find((c) => c.id === id)?.note ?? "" } : {}) })), { note: `${models.length} available. /model changes it at any time.`, ...(error ? { error } : {}) })
          : await w.type("Which model should be your default?", { placeholder: "the model's name", ...(error ?? listTrouble ? { error: (error ?? listTrouble)! } : {}) });
        if (chosen === undefined) return stop();
        if (chosen === BACK) {
          move(w.at - 1);
          break;
        }
        model = `${row.id}/${chosen}`;
        const started = Date.now();
        let failed: unknown;
        try {
          await w.busy(`Sending ${chosen} one test message`, testModel(model, 20_000));
        } catch (err) {
          failed = err;
        }
        if (failed !== undefined) {
          const next = await w.pick("The test message failed. What now?", [
            { value: "again", label: "Try the same model again", description: "" },
            { value: "model", label: "Pick another model", description: "" },
            { value: "provider", label: "Go back to the providers", description: "sign in again or choose another" },
            { value: "keep", label: "Keep this model anyway", description: "the first task may fail the same way" },
          ], { back: false, error: explain(failed, row.id, chosen) });
          if (next === undefined || next === BACK) return stop();
          if (next === "provider") {
            move(step("Provider"));
            break;
          }
          if (next !== "keep") {
            if (next === "again") models = [chosen, ...models.filter((id) => id !== chosen)];
            break;
          }
          w.answer(`${chosen} ${dim("· kept without a working test")}`);
        } else w.answer(`${chosen} ${dim(`· answered in ${((Date.now() - started) / 1000).toFixed(1)}s`)}`);
        saveUserSetting("model", model);
        // A level saved for an earlier model may not exist on this one.
        const saved = loadSettings(process.cwd()).values.effort;
        if (saved && !effortsFor(model).levels.includes(saved)) saveUserSetting("effort", undefined);
        move(w.at + 1);
        break;
      }
      case "Effort": {
        const efforts = effortsFor(model);
        if (!efforts.levels.length) {
          if (!forward) {
            move(w.at - 1);
            break;
          }
          w.answer(dim("this model has no levels"));
          move(w.at + 1);
          break;
        }
        const usual = `the model's default${efforts.default ? ` (${efforts.default})` : ""}`;
        const level = await w.pick("How hard should it think?", [{ value: "", label: usual, description: "recommended" }, ...efforts.levels.map((l) => ({ value: l, label: l, description: EFFORT_HELP[l] ?? "" }))], { note: "More thinking is slower and costs more. /effort changes it at any time." });
        if (level === undefined) return stop();
        if (level === BACK) {
          move(w.at - 1);
          break;
        }
        saveUserSetting("effort", level || undefined);
        w.answer(level || usual);
        move(w.at + 1);
        break;
      }
      case "Permissions": {
        const probe = createSandbox({ mode: "auto", cwd: process.cwd(), allowNet: false, extraWritable: [] });
        const sandboxed = holdsNetwork(probe);
        const choices = modeChoices(sandboxed).map((c) => (c.value === "auto-edit" ? { ...c, label: `${c.label} (recommended)` } : c)).sort((a, b) => Number(b.value === "auto-edit") - Number(a.value === "auto-edit"));
        const mode = await w.pick("How often should it ask before acting?", choices, { note: `${sandboxed ? "Commands run in a sandbox here, so they cannot reach the network or write outside the folder." : "Commands are not held back from the network here, so asking first is the safer choice."} Every file edit can be undone with /undo. /permissions changes this at any time.` });
        if (mode === undefined) return stop();
        if (mode === BACK) {
          move(w.at - 1);
          break;
        }
        saveUserSetting("approvals", mode);
        w.answer(choices.find((c) => c.value === mode)!.label.replace(" (recommended)", ""));
        move(w.at + 1);
        break;
      }
      case "First task": {
        const tasks = firstTasks(process.cwd());
        const chosen = await w.pick("What should it do first?", tasks, { note: "Pick one to see keyser work, or start with your own words." });
        if (chosen === undefined) return stop();
        if (chosen === BACK) {
          move(w.at - 1);
          break;
        }
        task = chosen || undefined;
        w.answer(tasks.find((t) => t.value === chosen)!.label);
        move(w.at + 1);
        break;
      }
      default: {
        w.finish(offerTask ? [`${dim("Opening your session.")} ${dim("/help lists every command;")} ${bold("/settings")} ${dim("changes anything you chose here.")}`] : [`${dim("Run")} ${bold("keyser")} ${dim("in a project to start.")} ${bold("/settings")} ${dim("changes anything you chose here.")}`, ""]);
        return { code: 0, ...(task ? { firstTask: task } : {}) };
      }
    }
  }
}
