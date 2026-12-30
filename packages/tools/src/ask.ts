// ask: put one question to the user when the work cannot go on without their choice.
import { ToolError, type Tool } from "@agent-harness/core/tools/types.ts";

/** Shows the question and resolves with the user's answer in their own words, or undefined if they dismissed it. */
export type AskHandler = (question: string, options: string[]) => Promise<string | undefined>;

export function parseOptions(raw: unknown): string[] {
  return String(raw ?? "")
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter(Boolean);
}

export function askTool(handler: AskHandler): Tool {
  return {
    // Nothing is changed, but the user can answer only one question at a time.
    readOnly: false,
    asks: false,
    spec: {
      name: "ask",
      description: "Ask the user one question and wait for the answer. Use it only when the request can be read in ways that lead to different work, or a choice is theirs to make. Do not ask for permission to act, or about anything you can find out with your tools.",
      schema: {
        type: "object",
        properties: {
          question: { type: "string", description: "The question, in one or two sentences" },
          options: { type: "string", description: "Two to four answers to choose from, one per line, the one you recommend first. The user can also type their own" },
        },
        required: ["question", "options"],
        additionalProperties: false,
      },
    },
    async run(input) {
      const question = String(input.question).trim();
      const options = parseOptions(input.options);
      if (!question) throw new ToolError("The question is empty.");
      if (options.length < 2 || options.length > 4) throw new ToolError(`Give two to four options, one per line. Got ${options.length}.`);
      const answer = await handler(question, options);
      if (answer === undefined || !answer.trim()) return "The user closed the question without answering. Use your own judgement, and say which way you went.";
      return `The user answered: ${answer.trim()}`;
    },
  };
}
