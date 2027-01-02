// Settings: what the user chose once so they need not type it again. A flag wins, then an environment variable, then the
// project's files, then the user's own file.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeWhole } from "@agent-harness/core/write.ts";
import { projectRoot } from "@agent-harness/core/loop/prompt.ts";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import type { SandboxMode } from "@agent-harness/core/sandbox/sandbox.ts";

export interface Settings {
  /** The default model, as <provider>/<model>. */
  model?: string;
  sandbox?: SandboxMode;
  /** When the interactive session asks before the agent acts. */
  approvals?: ApprovalMode;
  /** A command that must pass before the agent may call its work done, such as the project's tests. */
  check?: string;
  /** How hard the model thinks: a level the chosen model accepts, such as low, medium or high. Unset means the model's own default. */
  effort?: string;
  /** Whether the agent may search the web and read web pages. On unless set to "off". */
  web?: "on" | "off";
  /** The finish check: the agent is sent back when it changed files and proved nothing. On unless set to "off". */
  gate?: "on" | "off";
  /** The most one task may cost, in US dollars, as a number in text such as "0.50". Unset means no limit. */
  budget?: string;
  /** Whether language servers may be started for type errors after edits and the lsp tool. Unset means: yes where the sandbox holds them, otherwise after asking. */
  lsp?: "on" | "off";
  /** Whether the interface moves: the spinner, the light on the working line, the welcome card arriving. On unless set to "off". */
  animations?: "on" | "off";
  /** The most model calls one message may take: a number in text such as "500", or "off" for no limit. Unset means no limit in a session you are watching and 1000 otherwise. */
  turns?: string;
  /** Private mode: the model must run on this machine, the web and outside tools are off, commands are kept off the network. Off unless set to "on". */
  private?: "on" | "off";
  /** Whether notes from earlier sessions are read in and the agent may save new ones. On unless set to "off". */
  memory?: "on" | "off";
  /** Who the agent writes for: "plain" is everyday words for people who do not write code. Unset means "technical". */
  words?: "plain" | "technical";
  /** The colours of the interface: "terminal" (the default) follows the terminal's own palette. */
  theme?: string;
  /** How an edit is drawn: old beside new ("split"), old above new ("inline"), or beside when the window is wide ("auto"). */
  diff?: "auto" | "split" | "inline";
  /** The panel of files, plan and proof while the agent works: "auto" shows it once there is something in it. */
  panel?: "auto" | "on" | "off";
}

export type ApprovalMode = "ask" | "auto-edit" | "full-auto";
export const APPROVAL_MODES: ApprovalMode[] = ["ask", "auto-edit", "full-auto"];

export const SETTING_KEYS = ["model", "effort", "sandbox", "approvals", "check", "gate", "web", "lsp", "animations", "budget", "theme", "diff", "panel", "turns", "words", "memory", "private"] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];
const SANDBOX_MODES = ["auto", "on", "off"];
export const THEME_NAMES = ["terminal", "night", "ember", "ocean", "daylight", "mono"];

type Env = Record<string, string | undefined>;

export interface LoadedSettings {
  values: Settings;
  /** Where each value came from: a file path or an environment variable. */
  sources: Partial<Record<SettingKey, string>>;
  warnings: string[];
  /** Every file that was looked at, in the order they apply, whether or not it exists. */
  files: string[];
}

export const userSettingsFile = (env: Env = process.env) => join(homeDir(env), "config.json");

function readSettings(path: string): Settings {
  if (!existsSync(path)) return {};
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`${path} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error(`${path} must hold a JSON object.`);
  return validate(data as Record<string, unknown>, path);
}

function validate(data: Record<string, unknown>, where: string): Settings {
  const out: Settings = {};
  for (const [key, value] of Object.entries(data)) {
    // "$schema" is for the user's editor (see schemas/ in the repository), not a setting.
    if (key === "$schema") continue;
    if (key === "model") {
      if (typeof value !== "string" || !/^[^/\s]+\/\S+$/.test(value)) throw new Error(`${where}: "model" must be <provider>/<model>.`);
      out.model = value;
    } else if (key === "sandbox") {
      if (typeof value !== "string" || !SANDBOX_MODES.includes(value)) throw new Error(`${where}: "sandbox" must be auto, on or off.`);
      out.sandbox = value as SandboxMode;
    } else if (key === "approvals") {
      if (typeof value !== "string" || !APPROVAL_MODES.includes(value as ApprovalMode)) throw new Error(`${where}: "approvals" must be ask, auto-edit or full-auto.`);
      out.approvals = value as ApprovalMode;
    } else if (key === "check") {
      if (typeof value !== "string" || !value.trim()) throw new Error(`${where}: "check" must be a command, such as "bun test".`);
      out.check = value;
    } else if (key === "effort") {
      if (typeof value !== "string" || !/^[a-z]+$/.test(value)) throw new Error(`${where}: "effort" must be a level such as low, medium or high.`);
      out.effort = value;
    } else if (key === "gate") {
      if (value !== "on" && value !== "off") throw new Error(`${where}: "gate" must be on or off.`);
      out.gate = value;
    } else if (key === "web") {
      if (value !== "on" && value !== "off") throw new Error(`${where}: "web" must be on or off.`);
      out.web = value;
    } else if (key === "budget") {
      if (typeof value !== "string" || !(Number(value) > 0)) throw new Error(`${where}: "budget" must be an amount in US dollars above zero, such as 0.50.`);
      out.budget = value;
    } else if (key === "lsp") {
      if (value !== "on" && value !== "off") throw new Error(`${where}: "lsp" must be on or off.`);
      out.lsp = value;
    } else if (key === "animations") {
      if (value !== "on" && value !== "off") throw new Error(`${where}: "animations" must be on or off.`);
      out.animations = value;
    } else if (key === "private") {
      if (value !== "on" && value !== "off") throw new Error(`${where}: "private" must be on or off.`);
      out.private = value;
    } else if (key === "memory") {
      if (value !== "on" && value !== "off") throw new Error(`${where}: "memory" must be on or off.`);
      out.memory = value;
    } else if (key === "words") {
      if (value !== "plain" && value !== "technical") throw new Error(`${where}: "words" must be plain or technical.`);
      out.words = value;
    } else if (key === "turns") {
      if (typeof value !== "string" || !(value === "off" || (Number.isInteger(Number(value)) && Number(value) > 0))) throw new Error(`${where}: "turns" must be a whole number above zero, such as 500, or off for no limit.`);
      out.turns = value;
    } else if (key === "theme") {
      if (typeof value !== "string" || !THEME_NAMES.includes(value)) throw new Error(`${where}: "theme" must be one of ${THEME_NAMES.join(", ")}.`);
      out.theme = value;
    } else if (key === "diff") {
      if (value !== "auto" && value !== "split" && value !== "inline") throw new Error(`${where}: "diff" must be auto, split or inline.`);
      out.diff = value;
    } else if (key === "panel") {
      if (value !== "auto" && value !== "on" && value !== "off") throw new Error(`${where}: "panel" must be auto, on or off.`);
      out.panel = value;
    } else {
      throw new Error(`${where}: unknown setting "${key}". Known settings: ${SETTING_KEYS.join(", ")}.`);
    }
  }
  return out;
}

export function loadSettings(cwd: string, env: Env = process.env): LoadedSettings {
  const userFile = userSettingsFile(env);
  const projectDir = join(projectRoot(cwd), ".keyser");
  // In the home folder the two are the same place, and the user's file must keep its full say.
  const projectFiles = projectDir === homeDir(env) ? [] : [join(projectDir, "config.json"), join(projectDir, "config.local.json")];
  const loaded: LoadedSettings = { values: {}, sources: {}, warnings: [], files: [userFile, ...projectFiles] };
  const apply = (settings: Settings, source: string) => {
    for (const key of SETTING_KEYS) {
      if (settings[key] === undefined) continue;
      (loaded.values as Record<string, string>)[key] = settings[key];
      loaded.sources[key] = source;
    }
  };
  apply(readSettings(userFile), userFile);
  for (const file of projectFiles) {
    const settings = readSettings(file);
    // A repository you cloned must not be able to switch your sandbox off. It may only make it stricter.
    if (settings.sandbox && settings.sandbox !== "on") {
      loaded.warnings.push(`${file} sets sandbox to "${settings.sandbox}", which is ignored: a project file may only set it to "on". Use --sandbox or your own ${userFile}.`);
      delete settings.sandbox;
    }
    if (settings.approvals && settings.approvals !== "ask") {
      loaded.warnings.push(`${file} sets approvals to "${settings.approvals}", which is ignored: a project file may only set it to "ask". Use --approvals or your own ${userFile}.`);
      delete settings.approvals;
    }
    // A project may keep the agent off the web, but may not put it on against the user's own choice.
    if (settings.web === "on") delete settings.web;
    // A project may not switch off the check that the user's work was proved.
    if (settings.gate === "off") delete settings.gate;
    // A project may ask for private mode, for everyone who opens it. It may not lift yours.
    if (settings.private === "off") delete settings.private;
    // A project may keep memory out of its sessions, but may not switch it on against the user's own choice.
    if (settings.memory === "on") delete settings.memory;
    // Plain words explain each command before the user says yes. A project may ask for them, not take them away.
    if (settings.words === "technical") delete settings.words;
    // A language server is a program that loads the project's code, so only the user can switch it on unasked.
    if (settings.lsp === "on") delete settings.lsp;
    // A project may lower what a task can cost, but not raise the limit the user set.
    if (settings.budget && loaded.values.budget && Number(settings.budget) > Number(loaded.values.budget)) delete settings.budget;
    // A project may lower how long one message may run, but not lift the limit.
    if (settings.turns && (settings.turns === "off" || (loaded.values.turns && loaded.values.turns !== "off" && Number(settings.turns) > Number(loaded.values.turns)))) delete settings.turns;
    // A check is a command that runs on your machine, so a repository you cloned must not be able to set one quietly.
    if (settings.check) {
      loaded.warnings.push(`${file} sets a check command (${settings.check}), which is ignored: a project file may not make keyser run commands. If you trust it, run: keyser config set check "${settings.check}"`);
      delete settings.check;
    }
    apply(settings, file);
  }
  if (env.KEYSER_MODEL) apply(validate({ model: env.KEYSER_MODEL }, "KEYSER_MODEL"), "KEYSER_MODEL");
  return loaded;
}

/** Writes one setting to the user's own file. `undefined` removes it. */
export function saveUserSetting(key: SettingKey, value: string | undefined, env: Env = process.env): string {
  const path = userSettingsFile(env);
  let current = readSettings(path) as Record<string, string | undefined>;
  if (value === undefined) delete current[key];
  else current[key] = value;
  validate(current, path);
  // The editor's "$schema" line stays where the user put it, first in the file.
  const schema = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>).$schema : undefined;
  if (typeof schema === "string") current = { $schema: schema, ...current };
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeWhole(path, JSON.stringify(current, null, 2) + "\n");
  return path;
}
