import { expect, test } from "bun:test";
import { classify, parseDuration, parseTasks, reportMarkdown, type Night } from "../src/commands/overnight.ts";

test("a task file is a list, one task for each top-level item, with ticked items left out", () => {
  const tasks = parseTasks("# Tonight\r\n\r\n- [ ] Fix the login redirect\r\n  It loops when the session expired.\r\n  - see auth.ts\r\n- [x] Already done\r\n* Update the README\n\n## Later\n1. Add a test for pages()\n2) Remove the old flag\n");
  expect(tasks.map((t) => t.title)).toEqual(["Fix the login redirect", "Update the README", "Add a test for pages()", "Remove the old flag"]);
  expect(tasks[0]!.text).toBe("Fix the login redirect\nIt loops when the session expired.\n- see auth.ts");
  // Without a list, each paragraph is a task, and headings are only titles.
  expect(parseTasks("# Plan\n\nFix the redirect.\nIt loops.\n\nUpdate the README.\n").map((t) => t.text)).toEqual(["Fix the redirect.\nIt loops.", "Update the README."]);
  expect(parseTasks("\n# Nothing\n")).toEqual([]);
  expect(parseTasks(`- ${"long ".repeat(40)}`)[0]!.title.length).toBe(80);
});

test("times and failures are read the way the report describes them", () => {
  expect(parseDuration("45m", "--task-timeout")).toBe(45 * 60_000);
  expect(parseDuration("2h", "--max-wait")).toBe(7_200_000);
  expect(parseDuration("90s", "--task-timeout")).toBe(90_000);
  expect(parseDuration("30", "--task-timeout")).toBe(30 * 60_000);
  expect(() => parseDuration("soon", "--task-timeout")).toThrow("--task-timeout must be a time such as 45m, 2h or 90s.");
  expect(classify("HTTP 429: rate limit reached")).toBe("limit");
  expect(classify("You have hit your usage limit. Try again at 6pm.")).toBe("limit");
  expect(classify("HTTP 529 overloaded")).toBe("limit");
  expect(classify("HTTP 401: invalid api key")).toBe("auth");
  expect(classify("HTTP 503: bad gateway")).toBe("passing");
  expect(classify("fetch failed: ECONNRESET")).toBe("passing");
});

test("the report says what finished, what did not and why, and never calls unproved work proved", () => {
  const base = { tries: 1, costUsd: 0.25, priced: true, seconds: 100, changes: [] };
  const night: Night = {
    id: "n", cwd: "/work", started: "2027-01-01T00:00:00.000Z", ended: "2027-01-01T06:00:00.000Z", stopped: "the budget of $1.00 was used up",
    options: { budgetUsd: 1, taskTimeoutMs: 1, retries: 3, maxWaitMs: 1, onlyProved: false, pass: [] },
    tasks: [
      { ...base, n: 1, title: "Fix a | b", text: "", outcome: "done", result: "fail-first", changes: [{ path: "a.ts", status: "changed", added: 1, removed: 1 }] },
      { ...base, n: 2, title: "Write docs", text: "", outcome: "done", result: "unverified", changes: [{ path: "b.md", status: "new", added: 3, removed: 0 }] },
      { ...base, n: 3, title: "Hangs", text: "", outcome: "stuck", why: "it was still going after 45m and was stopped" },
      { ...base, n: 4, title: "Late", text: "", outcome: "not started", why: "the budget of $1.00 was used up", tries: 0, costUsd: 0 },
    ],
  };
  const report = reportMarkdown(night, "/records");
  expect(report).toContain("- **Finished:** 2 of 4 tasks, 1 with proof");
  expect(report).toContain("- **Spent:** $0.7500 of a $1.00 budget");
  expect(report).toContain("- **Stopped early:** the budget of $1.00 was used up");
  expect(report).toContain("| 1 | Fix a \\| b | done | PROVED, test first | 1 | $0.2500 | 2m | 1 |");
  expect(report).toContain("| 2 | Write docs | done | NOT PROVED | 1 |");
  expect(report).toContain("| 4 | Late | not started |  |  |  |  |  |");
  expect(report).toContain("**stuck**: it was still going after 45m and was stopped");
});
