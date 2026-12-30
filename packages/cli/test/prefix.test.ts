// What every model call pays for before the conversation starts: the system prompt and the always-on tools.
import { expect, test } from "bun:test";
import { profile } from "../../core/test/helpers.ts";
import { webFetchTool } from "@agent-harness/web/fetch.ts";
import { webSearchTool } from "@agent-harness/web/search.ts";

test("the prompt and every always-on tool definition stay inside the prefix budget", async () => {
  const { buildSystemPrompt } = await import("@agent-harness/core/loop/prompt.ts");
  const { ALL_TOOLS } = await import("@agent-harness/core/tools/index.ts");
  const { shellTool } = await import("@agent-harness/core/tools/bash.ts");
  const { defaultShell } = await import("@agent-harness/core/sandbox/shell.ts");
  const { JobManager, jobTool } = await import("@agent-harness/tools/jobs.ts");
  const { askTool } = await import("@agent-harness/tools/ask.ts");
  const { todoTool } = await import("@agent-harness/tools/todo.ts");
  const { McpHub, mcpTools } = await import("@agent-harness/mcp/hub.ts");
  const { skillTool } = await import("@agent-harness/tools/skills.ts");
  const { BrowserSession, browserTool } = await import("@agent-harness/browser/tool.ts");
  const { LspHub } = await import("@agent-harness/lsp/client.ts");
  const { lspTool } = await import("@agent-harness/lsp/tool.ts");
  const { taskTool } = await import("@agent-harness/tools/task.ts");
  const jobs = new JobManager("unused");
  const skills = Array.from({ length: 5 }, (_, i) => ({ name: `skill-${i}`, description: "How this team does one kind of work, in a sentence", dir: "/s", body: "x" }));
  const registry = { ...ALL_TOOLS, bash: shellTool(defaultShell(), jobs), job: jobTool(jobs), web_search: webSearchTool([]), web_fetch: webFetchTool(), ask: askTool(async () => undefined), todo: todoTool(), browser: browserTool(new BrowserSession()), lsp: lspTool(new LspHub("unused")), task: taskTool(async () => ({ text: "", status: "done", turns: 0 })), skill: skillTool(skills), ...mcpTools(new McpHub({ github: { command: "x" }, tracker: { command: "y" } })) };
  const specs = Object.values(registry).map((t) => t.spec);
  const chars = buildSystemPrompt(profile(), "/work/project").length + JSON.stringify(specs).length;
  // About four characters to a token. The prefix is paid on every model call, so it is held to roughly 3,000 tokens.
  expect(chars / 4).toBeLessThan(3000);
  console.log(`prefix: about ${Math.round(chars / 4)} tokens`);
});
