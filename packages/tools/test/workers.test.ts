import { expect, test } from "bun:test";
import type { ToolContext } from "@agent-harness/core/tools/types.ts";
import { parseJobs, workersTool, type WorkerReport } from "../src/workers.ts";

const ctx = {} as ToolContext;
const report = (over: Partial<WorkerReport>): WorkerReport => ({ description: "Job", status: "done", text: "Did it.", applied: [], merged: [], clashes: [], refused: 0, ...over });

test("jobs are split at lines of dashes, and the first line of each is its name", () => {
  expect(parseJobs("Fix the parser\nChange parse() in src/parse.ts.\nRun the tests.\n---\n# Update docs\r\nRewrite the README section.\n\n----\n")).toEqual([
    { description: "Fix the parser", prompt: "Change parse() in src/parse.ts.\nRun the tests." },
    { description: "Update docs", prompt: "Rewrite the README section." },
  ]);
  expect(parseJobs("")).toEqual([]);
  // Dashes inside a line are not a break.
  expect(parseJobs("One\nuse --- as a divider in the file")).toHaveLength(1);
});

test("the report tells the agent what is in the project now and what it still has to do", async () => {
  const tool = workersTool(async (jobs) => {
    expect(jobs[0]!.prompt).toStartWith("You are a worker for another agent");
    return [
      report({ description: "Parser", applied: ["src/parse.ts"], merged: ["src/index.ts"] }),
      report({ description: "Docs", clashes: [{ path: "README.md", kept: "/records/clash/README.md" }], refused: 2 }),
      report({ description: "Tests", status: "max_turns", text: "Half way.", copy: "/records/3/work" }),
      report({ description: "Nothing", text: "" }),
    ];
  });
  expect(tool.readOnly).toBe(false);
  const out = String(await tool.run({ jobs: ["Parser", "Docs", "Tests", "Nothing"].map((n) => `${n}\nDo the ${n} part of the work in its own files and check it.`).join("\n---\n") }, ctx));
  expect(out).toContain("## Worker 1: Parser\nBrought into the project: src/parse.ts\nCombined with changes already in the project (read these again before relying on them): src/index.ts\nIts report:\nDid it.");
  expect(out).toContain("CLASH in README.md: it changed here too, in the same lines. The project's file was left as it is. The worker's version is at /records/clash/README.md; read both and merge them yourself.");
  expect(out).toContain("2 of its steps were refused");
  expect(out).toContain("## Worker 3: Tests\nIt stopped early (max turns), so NONE of its changes were brought into the project. Its copy is kept at /records/3/work.\nIts report (unfinished):\nHalf way.");
  expect(out).toContain("## Worker 4: Nothing\nIt finished and changed no files.");
  await expect(tool.run({ jobs: "" }, ctx)).rejects.toThrow("Give at least one job.");
});

test("a path that was not brought in because of a link is reported", async () => {
  const tool = workersTool(async () => [report({ applied: ["a.ts"], links: ["out/secret.txt"] })]);
  expect(String(await tool.run({ jobs: "Job\nDo this part of the work in its own files and check it." }, ctx))).toContain("NOT brought in, because the path is a link or goes through one: out/secret.txt.");
});
