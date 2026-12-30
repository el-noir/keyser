import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectInstructions, projectRoot } from "../../src/loop/prompt.ts";
import { tmp } from "../helpers.ts";

test("instructions come from the user's folder, then each folder from the project root down", () => {
  const home = tmp();
  const outer = tmp();
  const repo = join(outer, "repo");
  const cwd = join(repo, "packages", "api");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(home, "AGENTS.md"), "Mine.");
  writeFileSync(join(repo, "CLAUDE.md"), "Root.");
  writeFileSync(join(cwd, "AGENTS.md"), "Nearest.");
  writeFileSync(join(cwd, "CLAUDE.md"), "Not read: AGENTS.md wins in the same folder.");
  // A file above the project root belongs to something else.
  writeFileSync(join(outer, "AGENTS.md"), "Outside.");

  expect(projectRoot(cwd)).toBe(repo);
  expect(projectInstructions(cwd, home)).toBe(
    [
      '<project-instructions file="~/.keyser/AGENTS.md">\nMine.\n</project-instructions>',
      '<project-instructions file="../../CLAUDE.md">\nRoot.\n</project-instructions>',
      '<project-instructions file="AGENTS.md">\nNearest.\n</project-instructions>',
    ].join("\n\n"),
  );
});

test("outside a repository only the working folder is read", () => {
  const dir = tmp();
  const cwd = join(dir, "work");
  mkdirSync(cwd);
  writeFileSync(join(dir, "AGENTS.md"), "Parent.");
  expect(projectInstructions(cwd)).toBe("");
  writeFileSync(join(cwd, "AGENTS.md"), "Here.");
  expect(projectInstructions(cwd)).toBe('<project-instructions file="AGENTS.md">\nHere.\n</project-instructions>');
});
