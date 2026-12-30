// `keyser doctor`: checks the install and says how to fix what is wrong. `keyser models` lives here too, as both ask the provider.
import { LspHub } from "@agent-harness/lsp/client.ts";
import { findBrowser } from "@agent-harness/browser/cdp.ts";
import { loadSkills } from "@agent-harness/tools/skills.ts";
import { loadMcpConfig, skillDirs } from "../config/mcp.ts";
import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { loadBuiltinProfiles } from "@agent-harness/core/model/profile.ts";
import { projectInstructions } from "@agent-harness/core/loop/prompt.ts";
import { homeDir, loadProviders, resolveCredentials, resolveModel } from "@agent-harness/core/providers/registry.ts";
import { createSandbox } from "@agent-harness/core/sandbox/sandbox.ts";
import { defaultShell } from "@agent-harness/core/sandbox/shell.ts";
import { loadSettings } from "../config/settings.ts";
import { CLAUDE_CODE, CLAUDE_CODE_CHOICES } from "../providers/claudecode.ts";
import { listFailure, listModels } from "../providers/models.ts";
import { UsageError } from "../io/usage.ts";
import { providerStatus, searchStatus } from "./accounts.ts";

export async function models(args: string[]): Promise<number> {
  const providers = loadProviders();
  const name = args[0] ?? loadSettings(process.cwd()).values.model?.split("/")[0];
  if (name === CLAUDE_CODE) {
    // Claude Code has no way to ask it for a list, so these are the names it is known to take.
    for (const c of CLAUDE_CODE_CHOICES) process.stdout.write(`${CLAUDE_CODE}/${c.id.padEnd(20)} ${c.note}\n`);
    return 0;
  }
  const entry = name ? providers[name] : undefined;
  if (!name || !entry) throw new UsageError(`Name a provider: keyser models <provider>. Providers: ${Object.keys(providers).join(", ")}.`);
  const creds = resolveCredentials(name, entry);
  if (creds.source === "missing" && !(entry.baseUrlEnv && process.env[entry.baseUrlEnv])) throw new Error(`${name} has no key yet. Save one with: keyser login ${name}`);
  let ids: string[];
  try {
    ids = await listModels(entry, creds);
  } catch (err) {
    throw new Error(listFailure(name, entry, creds, err));
  }
  for (const id of ids) process.stdout.write(`${name}/${id}\n`);
  return 0;
}

export async function doctor(args: string[], version: string): Promise<number> {
  const offline = args.includes("--offline");
  const cwd = process.cwd();
  let problems = 0;
  const ok = (text: string) => process.stdout.write(`  ok       ${text}\n`);
  const note = (text: string) => process.stdout.write(`  note     ${text}\n`);
  const problem = (text: string, fix: string) => {
    problems++;
    process.stdout.write(`  PROBLEM  ${text}\n           Fix: ${fix}\n`);
  };

  ok(`keyser ${version} on ${process.platform} ${process.arch}, Bun ${process.versions.bun ?? "unknown"}`);

  const home = homeDir();
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    accessSync(home, constants.W_OK);
    ok(`settings folder ${home} is writable`);
  } catch {
    problem(`cannot write to ${home}`, `make it writable, or set KEYSER_HOME to a folder that is`);
  }

  let model: string | undefined;
  try {
    const settings = loadSettings(cwd);
    for (const warning of settings.warnings) note(warning);
    model = settings.values.model;
    if (model) ok(`default model ${model} (from ${settings.sources.model})`);
    else problem("no default model is chosen", "run `keyser setup`");
  } catch (err) {
    problem(err instanceof Error ? err.message : String(err), "correct or delete that file");
  }

  if (model) {
    try {
      const providers = loadProviders();
      const target = resolveModel(model, loadBuiltinProfiles(), providers);
      const status = providerStatus(target.provider, target.entry);
      if (!status.ready) {
        problem(`${target.provider}: ${status.text}`, `run \`keyser login ${target.provider}\``);
      } else if (offline) {
        ok(`${target.provider}: ${status.text} (not tested, --offline)`);
      } else {
        try {
          const ids = await listModels(target.entry, resolveCredentials(target.provider, target.entry));
          ok(`${target.provider}: ${status.text}, and it answered`);
          if (ids.length && !ids.includes(target.model)) note(`${target.provider} does not list a model called "${target.model}". \`keyser models ${target.provider}\` shows what it serves.`);
        } catch (err) {
          problem(`${target.provider} did not answer: ${err instanceof Error ? err.message : String(err)}`, `check the key with \`keyser login ${target.provider}\`, and your network`);
        }
      }
    } catch (err) {
      problem(err instanceof Error ? err.message : String(err), "run `keyser setup` to pick a model again");
    }
  }

  const sandbox = createSandbox({ mode: "auto", cwd, allowNet: false, extraWritable: [] });
  if (process.platform === "win32") {
    const shell = defaultShell();
    if (shell.kind === "bash") ok(`commands run in Git Bash (${shell.path})`);
    else note(`commands run in PowerShell (${shell.path}). Models write bash more reliably: install Git for Windows (https://git-scm.com/download/win) and keyser will use its bash.`);
    if (sandbox.backend === "restricted") ok("command sandbox: commands can write only in the project folder and their own temp folder. The network is not blocked, so the session still asks before commands unless you tell it not to.");
    else note(`the Windows command sandbox could not be set up${sandbox.why ? `: ${sandbox.why}` : ""}. File writes are still limited to the project folder; commands are not.`);
  } else if (sandbox.backend === "none") note("no command sandbox works here (bubblewrap on Linux, sandbox-exec on macOS). File writes are still limited to the project folder; commands are not. Inside a container this is expected.");
  else ok(`command sandbox: ${sandbox.backend}`);

  try {
    if (loadSettings(cwd).values.web === "off") note("web search and page reading are turned off (keyser config set web on)");
    else ok(`web search: ${searchStatus()}`);
  } catch {
    // The settings problem is already reported above.
  }

  const browserPath = findBrowser();
  if (browserPath) ok(`browser for the agent: ${browserPath}`);
  else note("no Chrome, Edge or Chromium found, so the agent has no browser tool (install one, or set KEYSER_BROWSER to its path)");

  try {
    const lspSetting = loadSettings(cwd).values.lsp;
    const languages = new LspHub(cwd).available();
    if (lspSetting === "off") note("language servers are turned off (keyser config set lsp on)");
    else if (languages.length) ok(`language servers for this project: ${languages.join(", ")} (type errors after edits, and the lsp tool)`);
    else note("no language server found for this project's languages, so edits are not type-checked as they are made (see docs/guides/code.md)");
  } catch {
    // The settings problem is already reported above.
  }

  const mcpConfig = loadMcpConfig(cwd);
  for (const line of mcpConfig.notes) note(line);
  const servers = Object.keys(mcpConfig.servers);
  if (servers.length) ok(`MCP servers: ${servers.join(", ")} (keyser mcp list checks that each starts)`);
  const skills = loadSkills(skillDirs(cwd));
  if (skills.length) ok(`skills: ${skills.map((s) => s.name).join(", ")}`);

  const instructions = [...projectInstructions(cwd, home).matchAll(/<project-instructions file="([^"]+)">/g)].map((m) => m[1]);
  if (instructions.length) ok(`instructions read here: ${instructions.join(", ")}`);
  else note(`no AGENTS.md here. \`keyser init\` writes one for this project.`);

  if (!existsSync(cwd)) problem("the current folder no longer exists", "cd to your project");
  note(process.stdin.isTTY ? "running in a terminal" : "input is not a terminal, so setup questions cannot be asked here");

  process.stdout.write(problems ? `\n${problems} problem${problems === 1 ? "" : "s"} found.\n` : "\nEverything needed is in place.\n");
  return problems ? 1 : 0;
}
