// The skills in the repository's skills/ folder are part of the program.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeDir } from "../../core/test/helpers.ts";
import type { ToolContext } from "@agent-harness/core/tools/types.ts";
import { builtinSkills, loadSkills, parseSkill, skillTool } from "../src/skills.ts";

const ctx = {} as ToolContext;
const dirs: string[] = [];
const text = async (r: ReturnType<ReturnType<typeof skillTool>["run"]>) => String(await r);
afterEach(() => { for (const d of dirs.splice(0)) removeDir(d); });

test("every folder under skills/ comes with keyser, and one of the user's with the same name replaces it", async () => {
  const shipped = join(import.meta.dir, "..", "..", "..", "skills");
  const folders = readdirSync(shipped).filter((f) => existsSync(join(shipped, f, "SKILL.md"))).sort();
  const builtin = builtinSkills();
  expect(builtin.map((s) => s.name).sort()).toEqual(folders);
  expect(folders).toContain("code-review");
  for (const skill of builtin) {
    // The text in the program is the text in the folder, with a header the list can use.
    expect(parseSkill(readFileSync(join(shipped, skill.name, "SKILL.md"), "utf8")).body).toBe(skill.body);
    expect(skill.description.length).toBeGreaterThan(20);
    expect(skill.description.length).toBeLessThan(160);
    expect(skill.body.length).toBeGreaterThan(400);
  }
  expect(await text(skillTool(loadSkills([])).run({ name: "debugging" }, ctx))).toStartWith('Skill "debugging", which comes with keyser\n\nA fix made before the cause is known');
  const root = mkdtempSync(join(tmpdir(), "keyser-skills-"));
  dirs.push(root);
  mkdirSync(join(root, "code-review"));
  writeFileSync(join(root, "code-review", "SKILL.md"), "---\nname: code-review\ndescription: Our way\n---\nTwo approvals.");
  const mine = loadSkills([root]);
  expect(mine.length).toBe(builtin.length);
  expect(mine.find((s) => s.name === "code-review")).toMatchObject({ description: "Our way", dir: join(root, "code-review") });
});
