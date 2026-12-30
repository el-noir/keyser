// The files under examples/ are meant to be copied, so each one is loaded the way keyser would load it.
import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProviders } from "@agent-harness/core/providers/registry.ts";
import { loadSkills } from "@agent-harness/tools/skills.ts";
import { readMcpFile } from "../src/config/mcp.ts";
import { loadSettings } from "../src/config/settings.ts";

const examples = join(import.meta.dir, "..", "..", "..", "examples");
const tmp = () => mkdtempSync(join(tmpdir(), "keyser-examples-"));

test("the personal settings example loads as a user's own file", () => {
  const home = tmp();
  cpSync(join(examples, "settings", "personal.json"), join(home, "config.json"));
  const { values, warnings } = loadSettings(tmp(), { KEYSER_HOME: home });
  expect(warnings).toEqual([]);
  expect(values.model).toBe("anthropic/claude-opus-5-6");
  expect(values.check).toBe("bun test");
});

test("the team settings example loads as a project file and loosens nothing", () => {
  const project = tmp();
  mkdirSync(join(project, ".git"));
  mkdirSync(join(project, ".keyser"));
  cpSync(join(examples, "settings", "team.json"), join(project, ".keyser", "config.json"));
  const { values, warnings } = loadSettings(project, { KEYSER_HOME: tmp() });
  expect(warnings).toEqual([]);
  expect(values.sandbox).toBe("on");
  expect(values.approvals).toBe("ask");
});

test("the providers example adds its providers to the built-in ones", () => {
  const home = tmp();
  cpSync(join(examples, "providers.json"), join(home, "providers.json"));
  const all = loadProviders({ KEYSER_HOME: home });
  expect(all.ollama?.baseUrl).toBe("http://localhost:11434/v1");
  expect(all.mylab?.keyEnv).toBe("MYLAB_KEY");
  expect(all.anthropic).toBeDefined();
});

test("the MCP example lists both kinds of server", () => {
  const { servers, problem } = readMcpFile(join(examples, "mcp.json"));
  expect(problem).toBeUndefined();
  expect(Object.keys(servers).sort()).toEqual(["files", "tracker"]);
});

test("the skill example is found with its name and description", () => {
  const skills = loadSkills([join(examples, "skills")], []);
  expect(skills.map((s) => s.name)).toEqual(["release-notes"]);
  expect(skills[0]!.description).toContain("release notes");
});
