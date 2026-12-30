// task: hand a self-contained piece of research to a helper agent with its own, empty conversation. The helper
// reads and searches as much as it needs and returns only its findings, so the main conversation stays short.
import { ToolError, type Tool } from "@agent-harness/core/tools/types.ts";

export interface HelperResult {
  /** The helper's final reply. */
  text: string;
  /** "done", or why it stopped early. */
  status: string;
  turns: number;
  error?: string;
}

/** Runs one helper to the end. It is given the whole prompt and knows nothing else of the conversation. */
export type HelperRunner = (prompt: string, signal?: AbortSignal) => Promise<HelperResult>;

/** The tools a helper may have. All of them only look, so helpers can run side by side and need no undo. */
export const HELPER_TOOLS = ["read", "search", "lsp", "web_search", "web_fetch", "skill"];

export const HELPER_BRIEF = "You are a helper working for another agent, not talking to the user. Do the task below with your tools, then reply once with what you found: the answer first, then the evidence as file paths with line numbers or web addresses. You can read and search but cannot change files or run commands. If the task cannot be done that way, say what is missing instead of guessing.\n\nTask:\n";

export function taskTool(run: HelperRunner): Tool {
  return {
    // Helpers only look, so several can work at once.
    readOnly: true,
    spec: {
      name: "task",
      description:
        "Give a self-contained question to a helper agent that has its own empty context and read-only tools (read, search, web). It returns only its findings, which keeps this conversation short. Use it for wide searches, such as finding every place a behaviour is implemented, or for several independent questions at once: call it more than once in the same turn and the helpers run side by side. Do the work yourself when it is a few lookups, or when it needs edits or commands.",
      schema: {
        type: "object",
        properties: {
          description: { type: "string", description: "Three to six words naming the job, shown to the user" },
          prompt: { type: "string", description: "Everything the helper needs: the question, what you already know, where to look, and what to report back. It sees nothing of this conversation" },
        },
        required: ["description", "prompt"],
        additionalProperties: false,
      },
    },
    async run(input, ctx) {
      const prompt = String(input.prompt ?? "").trim();
      if (prompt.length < 20) throw new ToolError("The prompt is too short for a helper that knows nothing of this conversation. Say what to find, where to look and what to report.");
      const result = await run(HELPER_BRIEF + prompt, ctx.signal);
      if (result.status === "aborted") throw new ToolError("The helper was interrupted before it finished.");
      const text = result.text.trim();
      if (result.status !== "done") {
        const why = result.error ?? result.status.replaceAll("_", " ");
        if (!text) throw new ToolError(`The helper stopped without an answer (${why}).`);
        return `[The helper stopped early (${why}) after ${result.turns} steps. Its last words follow; treat them as unfinished.]\n${text}`;
      }
      return text || "The helper finished without saying anything.";
    },
  };
}
