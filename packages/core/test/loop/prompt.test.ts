import { execFileSync } from "node:child_process";
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectOverview } from "../../src/loop/overview.ts";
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

test("the model is told what is in the project, two folders deep, and nothing about a folder that is no project", () => {
  const dir = tmp();
  writeFileSync(join(dir, "diary.txt"), "x");
  expect(projectOverview(dir)).toBe("");

  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  for (const folder of ["src/parts", "node_modules/left-pad", "many", "empty", ".cache"]) mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, "src", "a.js"), "");
  for (let i = 10; i < 50; i++) writeFileSync(join(dir, "many", `f${i}`), "");
  expect(projectOverview(dir)).toBe(`<project-files>
empty/
many/: ${Array.from({ length: 30 }, (_, i) => `f${i + 10}`).join("  ")}  ... 10 more
node_modules/
src/: parts/  a.js
diary.txt  package.json

Scripts in package.json:
test: node --test
</project-files>`);
});

test("what git leaves out is not listed, and neither is a home folder whose settings are kept in git", () => {
  const home = tmp();
  mkdirSync(join(home, ".git"));
  writeFileSync(join(home, "letter.txt"), "");
  mkdirSync(join(home, "Documents"));
  writeFileSync(join(home, "Documents", "bill.txt"), "");
  expect(projectOverview(home, home)).toBe("");
  expect(projectOverview(join(home, "Documents"), home)).toBe("");

  const dir = tmp();
  execFileSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(join(dir, ".gitignore"), "secrets/\n*.csv\n/src/made.ts\n");
  for (const folder of ["src", "secrets", "data"]) mkdirSync(join(dir, folder));
  for (const file of ["a.ts", "customers.csv", "src/b.ts", "src/made.ts", "secrets/key.pem"]) writeFileSync(join(dir, file), "");
  for (let i = 0; i < 1100; i++) writeFileSync(join(dir, "data", `${i}`), "");
  expect(projectOverview(dir, home)).toBe("<project-files>\ndata/\nsrc/: b.ts\na.ts\n</project-files>");
});
