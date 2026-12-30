// todo: a short task list the model keeps for long jobs, shown to the user as it changes.
import { ToolError, type Tool } from "@agent-harness/core/tools/types.ts";

export type TodoStatus = "todo" | "doing" | "done";

export interface TodoItem {
  text: string;
  status: TodoStatus;
}

const MARKS: Record<string, TodoStatus> = { " ": "todo", "": "todo", "~": "doing", ">": "doing", "-": "doing", x: "done", X: "done" };

/** Reads a checklist: `[ ]` to do, `[~]` in progress, `[x]` done. Lines that are not items are ignored. */
export function parseTodos(raw: unknown): TodoItem[] {
  const items: TodoItem[] = [];
  for (const line of String(raw ?? "").split("\n")) {
    const m = /^\s*(?:[-*]\s*)?\[(.?)\]\s*(.+?)\s*$/.exec(line);
    if (!m) continue;
    const status = MARKS[m[1]!];
    if (!status) throw new ToolError(`"[${m[1]}]" is not a mark. Use [ ] for to do, [~] for in progress and [x] for done.`);
    items.push({ text: m[2]!, status });
  }
  return items;
}

export function todoTool(onChange?: (items: TodoItem[]) => void): Tool {
  return {
    readOnly: false,
    asks: false,
    spec: {
      name: "todo",
      description: "Keep a task list for work with three or more steps. Send the whole list each time, replacing the last one: mark a step in progress before you start it and done as soon as it is finished. Skip it for small tasks.",
      schema: {
        type: "object",
        properties: { items: { type: "string", description: "The full list, one step per line: `[ ] to do`, `[~] in progress`, `[x] done`. Keep one step in progress" } },
        required: ["items"],
        additionalProperties: false,
      },
    },
    async run(input) {
      const items = parseTodos(input.items);
      if (!items.length) throw new ToolError("No steps were found. Write one per line, such as: [ ] Add the route");
      if (items.length > 30) throw new ToolError(`${items.length} steps is too many to follow. Group them into at most 30.`);
      onChange?.(items);
      const count = (status: TodoStatus) => items.filter((i) => i.status === status).length;
      const doing = items.filter((i) => i.status === "doing");
      const next = doing[0] ?? items.find((i) => i.status === "todo");
      const tail = count("done") === items.length ? "Every step is done." : doing.length > 1 ? `${doing.length} steps are marked in progress; keep it to one.` : next ? `${doing.length ? "In progress" : "Next"}: ${next.text}` : "";
      return `List saved: ${count("done")} of ${items.length} done. ${tail}`.trim();
    },
  };
}
