// The tools a session offers beyond the engine's own five, and where web search gets its results.
import type { ModelTarget, Credentials } from "@agent-harness/core/providers/registry.ts";
import { loadSavedKeys } from "@agent-harness/core/providers/registry.ts";
import { defaultShell } from "@agent-harness/core/sandbox/shell.ts";
import { shellTool } from "@agent-harness/core/tools/bash.ts";
import { ALL_TOOLS, type Tool } from "@agent-harness/core/tools/index.ts";
import { askTool, type AskHandler } from "@agent-harness/tools/ask.ts";
import { browserTool, type BrowserSession } from "@agent-harness/browser/tool.ts";
import { jobTool, type JobManager } from "@agent-harness/tools/jobs.ts";
import type { LspHub } from "@agent-harness/lsp/client.ts";
import { lspTool, withProblems } from "@agent-harness/lsp/tool.ts";
import { rememberTool, type RememberOptions } from "@agent-harness/tools/memory.ts";
import { taskTool, type HelperRunner } from "@agent-harness/tools/task.ts";
import { workersTool, type WorkerRunner } from "@agent-harness/tools/workers.ts";
import { mcpTools, type McpHub } from "@agent-harness/mcp/hub.ts";
import { skillTool, type Skill } from "@agent-harness/tools/skills.ts";
import { todoTool, type TodoItem } from "@agent-harness/tools/todo.ts";
import { webFetchTool } from "@agent-harness/web/fetch.ts";
import { SEARCH_SERVICES, claudeSearch, duckDuckGo, webSearchTool, type SearchSource } from "@agent-harness/web/search.ts";

type Env = Record<string, string | undefined>;

/** The name a search service's key is saved under, beside the model providers' keys. */
export const searchKeyName = (service: string) => `search:${service}`;

/** The search services the user has a key for, the environment first. */
export interface SearchKey {
  service: string;
  key: string;
  from: "environment" | "saved";
}

export function keyedSearch(env: Env = process.env): SearchKey[] {
  const saved = loadSavedKeys(env);
  const found: SearchKey[] = [];
  for (const [service, def] of Object.entries(SEARCH_SERVICES)) {
    const fromEnv = env[def.keyEnv];
    const key = fromEnv || saved[searchKeyName(service)];
    if (key) found.push({ service, key, from: fromEnv ? "environment" : "saved" });
  }
  return found;
}

/**
 * Where web search looks, in order: a service the user gave a key for, then Claude's own search when the session's
 * model is Claude with an API key, then the keyless page. A source that fails hands over to the next.
 */
export function searchSources(target?: Pick<ModelTarget, "entry" | "model">, creds?: Credentials, env: Env = process.env): SearchSource[] {
  const sources = keyedSearch(env).map(({ service, key }) => SEARCH_SERVICES[service]!.source(key));
  // Only with a key of the user's own: a plan sign-in is for the model, and search there is billed differently.
  if (target?.entry.wire === "anthropic" && !target.entry.auth && creds?.apiKey) sources.push(claudeSearch({ model: target.model, apiKey: creds.apiKey, ...(creds.baseUrl ? { baseUrl: creds.baseUrl } : {}) }));
  sources.push(duckDuckGo());
  return sources;
}

/** Every tool this session can offer, by name. The model's profile picks which of them are sent. */
export interface SessionToolOptions {
  web: boolean;
  target: Pick<ModelTarget, "entry" | "model">;
  creds: Credentials;
  onWeb: () => void;
  /** Background jobs. Without one, `bash` only runs commands to completion. */
  jobs?: JobManager;
  /** Puts a question to the user. Absent where nobody can answer, such as `keyser run`, and then the model has no `ask` tool. */
  ask?: AskHandler;
  onTodos?: (items: TodoItem[]) => void;
  /** The session's MCP servers. Absent when none is set up, and then the model has no tool_search or tool_call. */
  mcp?: McpHub;
  skills?: Skill[];
  /** The session's browser. Absent when no Chrome, Edge or Chromium is installed, and then the model has no browser tool. */
  browser?: BrowserSession;
  /** The browser is a panel of the app that shows the session, where the person watches the page. */
  panel?: boolean;
  /** The project's language servers. Absent when they are turned off or the model's profile does not use them. */
  lsp?: LspHub;
  /** Runs a helper agent. Absent inside a helper, so helpers cannot start helpers. */
  helper?: HelperRunner;
  /** Runs worker agents in copies of the project. Absent inside a worker, and where the work could not be brought back safely. */
  workers?: WorkerRunner;
  /** Notes kept between sessions. Absent where memory is off, and in runs that must not depend on earlier ones. */
  memory?: RememberOptions;
}

export function sessionTools(opts: SessionToolOptions): Record<string, Tool | undefined> {
  const registry: Record<string, Tool | undefined> = { ...ALL_TOOLS, todo: todoTool(opts.onTodos) };
  if (opts.jobs) {
    registry.bash = shellTool(defaultShell(), opts.jobs);
    registry.job = jobTool(opts.jobs);
  }
  if (opts.ask) registry.ask = askTool(opts.ask);
  if (opts.helper) registry.task = taskTool(opts.helper);
  if (opts.workers) registry.workers = workersTool(opts.workers);
  if (opts.memory) registry.remember = rememberTool(opts.memory);
  // Offered only where a language server is installed. Edits then come back with the errors they left behind.
  if (opts.lsp?.available().length) {
    registry.lsp = lspTool(opts.lsp);
    registry.write = withProblems(ALL_TOOLS.write!, opts.lsp);
    registry.edit = withProblems(ALL_TOOLS.edit!, opts.lsp);
  }
  // With the web off the browser still serves the app being built, on this machine only.
  if (opts.browser) registry.browser = browserTool(opts.browser, { localOnly: !opts.web, onWeb: opts.onWeb, ...(opts.panel ? { panel: true } : {}) });
  if (opts.skills?.length) registry.skill = skillTool(opts.skills);
  // What an outside tool returns can carry instructions, the same as a web page.
  if (opts.mcp) Object.assign(registry, mcpTools(opts.mcp, opts.onWeb));
  if (opts.web) {
    registry.web_search = webSearchTool(searchSources(opts.target, opts.creds), opts.onWeb);
    registry.web_fetch = webFetchTool({ onFetched: opts.onWeb });
  }
  return registry;
}
