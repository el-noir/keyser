import { expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyChanges, attemptLine, copyFolder, pickBest, type Attempt } from "../src/commands/best.ts";
import { loadSettings } from "../src/config/settings.ts";
import type { Receipt } from "../src/proof/receipt.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "keyser-best-"));
const receipt = (result: Receipt["result"], over: Partial<Receipt> = {}): Receipt => ({ result, task: "t", model: "m", files: [], ran: [], pictures: 0, steps: 3, costUsd: 0.01, seconds: 1, time: "", ...over }) as Receipt;
const attempt = (n: number, r: Receipt | undefined, lines: number): Attempt => ({ n, model: undefined, dir: "", traceDir: "", receipt: r, changes: lines ? [{ path: "a.js", status: "changed", added: lines, removed: 0 }] : [], status: "done" });

test("the attempt with the strongest proof wins; among equals, the smaller change, then the cheaper one", () => {
  const testFirst = attempt(1, receipt("fail-first"), 40);
  const checked = attempt(2, receipt("proved", { check: { command: "bun test", after: "passed", seconds: 1 } }), 5);
  const ranSomething = attempt(3, receipt("proved"), 2);
  const unproved = attempt(4, receipt("unverified", { why: "the last command the agent ran failed" }), 1);
  const nothing = attempt(5, undefined, 0);
  expect(pickBest([nothing, unproved, ranSomething, checked, testFirst])).toBe(testFirst);
  expect(pickBest([unproved, ranSomething, checked])).toBe(checked);
  expect(pickBest([attempt(1, receipt("fail-first"), 30), attempt(2, receipt("fail-first"), 8)])?.n).toBe(2);
  expect(pickBest([attempt(1, receipt("fail-first", { costUsd: 0.5 }), 8), attempt(2, receipt("fail-first", { costUsd: 0.1 }), 8)])?.n).toBe(2);
  // Work that proved nothing is never chosen, however small.
  expect(pickBest([unproved, nothing])).toBeUndefined();
  expect(attemptLine(unproved, undefined)).toContain("not proved: the last command the agent ran failed");
  expect(attemptLine(testFirst, testFirst)).toStartWith("→ 1  proved, test first · 1 file, 40 lines");
  expect(attemptLine(nothing, undefined)).toContain("changed nothing");
});

test("a copy shares the dependency folders, leaves the repository out, and the winner's changes come back", () => {
  const from = join(tmp(), "project");
  mkdirSync(join(from, "src", "node_modules", "dep"), { recursive: true });
  mkdirSync(join(from, ".git"));
  writeFileSync(join(from, ".git", "config"), "[core]");
  writeFileSync(join(from, "src", "a.js"), "one\n");
  writeFileSync(join(from, "old.js"), "old\n");
  writeFileSync(join(from, "src", "node_modules", "dep", "index.js"), "dep\n");
  const to = join(tmp(), "copy");
  copyFolder(from, to);
  expect(readFileSync(join(to, "src", "a.js"), "utf8")).toBe("one\n");
  expect(existsSync(join(to, ".git"))).toBe(false);
  expect(lstatSync(join(to, "src", "node_modules")).isSymbolicLink()).toBe(true);
  expect(readFileSync(join(to, "src", "node_modules", "dep", "index.js"), "utf8")).toBe("dep\n");

  writeFileSync(join(to, "src", "a.js"), "two\n");
  mkdirSync(join(to, "new"));
  writeFileSync(join(to, "new", "b.js"), "b\n");
  applyChanges(to, from, [{ path: "src/a.js", status: "changed", added: 1, removed: 1 }, { path: "new/b.js", status: "new", added: 1, removed: 0 }, { path: "old.js", status: "removed", added: 0, removed: 1 }]);
  expect(readFileSync(join(from, "src", "a.js"), "utf8")).toBe("two\n");
  expect(readFileSync(join(from, "new", "b.js"), "utf8")).toBe("b\n");
  expect(existsSync(join(from, "old.js"))).toBe(false);
  expect(existsSync(join(from, ".git", "config"))).toBe(true);
});

test("a project file may lower the budget the user set, and may not raise it", () => {
  const home = tmp();
  const project = tmp();
  mkdirSync(join(project, ".keyser"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ budget: "1" }));
  const env = { KEYSER_HOME: home };
  writeFileSync(join(project, ".keyser", "config.json"), JSON.stringify({ budget: "5" }));
  expect(loadSettings(project, env).values.budget).toBe("1");
  writeFileSync(join(project, ".keyser", "config.json"), JSON.stringify({ budget: "0.25" }));
  expect(loadSettings(project, env).values.budget).toBe("0.25");
  // The turn limit follows the same rule: a project may lower it, and may not lift it.
  writeFileSync(join(project, ".keyser", "config.json"), JSON.stringify({ turns: "off" }));
  expect(loadSettings(project, env).values.turns).toBeUndefined();
  writeFileSync(join(project, ".keyser", "config.json"), JSON.stringify({ turns: "50" }));
  expect(loadSettings(project, env).values.turns).toBe("50");
  writeFileSync(join(home, "config.json"), JSON.stringify({ budget: "free" }));
  expect(() => loadSettings(project, env)).toThrow("budget");
});
