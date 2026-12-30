// The files in schemas/ must say what the program really accepts: a schema that drifts makes an editor underline
// a file that works, or pass one that does not.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import builtinProviders from "../../packages/core/providers.json" with { type: "json" };
import { loadProviders } from "../../packages/core/src/providers/registry.ts";
import { WIRES } from "../../packages/core/src/types.ts";
import { removeDir, tmp } from "../../packages/core/test/helpers.ts";
import { readMcpFile } from "../../packages/cli/src/config/mcp.ts";
import { APPROVAL_MODES, loadSettings, saveUserSetting, SETTING_KEYS, THEME_NAMES } from "../../packages/cli/src/config/settings.ts";
import { problems } from "../support/schema.ts";

const root = join(import.meta.dir, "..", "..");
const schema = (name: string) => JSON.parse(readFileSync(join(root, "schemas", `${name}.schema.json`), "utf8")) as Record<string, any>;
const example = (path: string) => JSON.parse(readFileSync(join(root, "examples", path), "utf8")) as unknown;
const dirs: string[] = [];
const dir = () => { const d = tmp("keyser-schema-"); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) removeDir(d); });

/** Whether the program takes this as the user's own settings file. */
function programAccepts(settings: unknown): boolean {
  const home = dir();
  writeFileSync(join(home, "config.json"), JSON.stringify(settings));
  try {
    loadSettings(dir(), { KEYSER_HOME: home });
    return true;
  } catch {
    return false;
  }
}

test("each schema is itself well formed and has an address an editor can fetch", () => {
  const files = readdirSync(join(root, "schemas")).filter((f) => f.endsWith(".json")).sort();
  expect(files).toEqual(["config.schema.json", "mcp.schema.json", "providers.schema.json"]);
  for (const file of files) {
    const s = schema(file.replace(".schema.json", ""));
    expect(s.$id).toBe(`https://raw.githubusercontent.com/el-noir/keyser/main/schemas/${file}`);
    expect(s.$schema).toBe("http://json-schema.org/draft-07/schema#");
    // An empty object exercises every schema word, so one the checker does not know shows up here.
    expect(problems(s, {}).filter((p) => p.includes("does not know"))).toEqual([]);
  }
});

test("the settings schema lists exactly the settings the program knows, with the same choices", () => {
  const s = schema("config");
  expect(Object.keys(s.properties).filter((k) => k !== "$schema").sort()).toEqual([...SETTING_KEYS].sort());
  expect(s.properties.approvals.enum).toEqual(APPROVAL_MODES);
  expect(s.properties.theme.examples).toEqual(THEME_NAMES);
  for (const key of SETTING_KEYS) expect(s.properties[key].description.length).toBeGreaterThan(20);
});

test("the settings schema and the program agree on what is a valid file", () => {
  const s = schema("config");
  const cases: unknown[] = [
    {}, { model: "anthropic/claude-opus-5-6" }, { model: "opus" }, { model: "a/b c" }, { effort: "high" }, { effort: "High" }, { effort: 3 },
    { sandbox: "on" }, { sandbox: "maybe" }, { approvals: "full-auto" }, { approvals: "never" }, { check: "bun test" }, { check: "" },
    { web: "off" }, { web: true }, { lsp: "on" }, { lsp: "yes" }, { animations: "off" }, { animations: 0 },
    { budget: "0.50" }, { budget: "2" }, { budget: ".5" }, { budget: "0" }, { budget: "0.00" }, { budget: "-1" }, { budget: "free" }, { budget: 1 },
    { turns: "500" }, { turns: "off" }, { turns: "0" }, { turns: "1.5" }, { turns: 500 },
    { diff: "split" }, { diff: "side" }, { panel: "auto" }, { panel: "hidden" }, { theme: "night" }, { colour: "blue" },
    { $schema: s.$id, model: "ollama/qwen3-coder", sandbox: "auto" },
  ];
  for (const settings of cases) expect([JSON.stringify(settings), problems(s, settings).length === 0]).toEqual([JSON.stringify(settings), programAccepts(settings)]);
  // Both of the settings examples that people copy fit.
  expect(problems(s, example("settings/personal.json"))).toEqual([]);
  expect(problems(s, example("settings/team.json"))).toEqual([]);
});

test("a settings file with a $schema line loads, and keyser config set keeps the line", () => {
  const home = dir();
  const file = join(home, "config.json");
  const $schema = schema("config").$id as string;
  writeFileSync(file, JSON.stringify({ $schema, web: "off" }));
  expect(loadSettings(dir(), { KEYSER_HOME: home }).values).toEqual({ web: "off" });
  saveUserSetting("effort", "high", { KEYSER_HOME: home });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ $schema, web: "off", effort: "high" });
  expect(Object.keys(JSON.parse(readFileSync(file, "utf8")))[0]).toBe("$schema");
});

test("the MCP schema takes what the program takes and refuses what it skips", () => {
  const s = schema("mcp");
  expect(problems(s, example("mcp.json"))).toEqual([]);
  const good = { $schema: s.$id, mcpServers: { files: { command: "npx", args: ["-y", "server"], env: { TOKEN: "${TOKEN}" } }, "issue-tracker": { url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer x" } } } };
  const bad = { mcpServers: { "two words": { command: "x" }, under_score: { command: "x" }, empty: {}, ftp: { url: "ftp://example.com" }, blank: { command: "" } } };
  const home = dir();
  mkdirSync(join(home, "a"));
  writeFileSync(join(home, "a", "good.json"), JSON.stringify(good));
  writeFileSync(join(home, "a", "bad.json"), JSON.stringify(bad));
  expect(problems(s, good)).toEqual([]);
  expect(Object.keys(readMcpFile(join(home, "a", "good.json")).servers)).toEqual(["files", "issue-tracker"]);
  expect(readMcpFile(join(home, "a", "good.json")).problem).toBeUndefined();
  // Each entry the program skips is one the schema marks, and the other way round.
  expect(readMcpFile(join(home, "a", "bad.json")).servers).toEqual({});
  for (const [name, entry] of Object.entries(bad.mcpServers)) expect([name, problems(s, { mcpServers: { [name]: entry } }).length > 0]).toEqual([name, true]);
});

test("the providers schema fits the built-in list and the example, and a $schema line is not taken for a provider", () => {
  const s = schema("providers");
  expect(s.additionalProperties.properties.wire.enum).toEqual(WIRES);
  expect(problems(s, builtinProviders)).toEqual([]);
  expect(problems(s, example("providers.json"))).toEqual([]);
  expect(problems(s, { lab: { wire: "telnet", baseUrl: "http://x" } }).length).toBe(1);
  expect(problems(s, { lab: { baseUrl: "http://x" } }).length).toBe(1);
  expect(problems(s, { lab: { wire: "openai", baseUrl: "http://x", key: "sk-123" } })).toEqual(['$.lab: unknown key "key"']);
  const home = dir();
  writeFileSync(join(home, "providers.json"), JSON.stringify({ $schema: s.$id, lab: { wire: "openai", baseUrl: "http://127.0.0.1:9/v1" } }));
  const all = loadProviders({ KEYSER_HOME: home });
  expect(all.lab?.baseUrl).toBe("http://127.0.0.1:9/v1");
  expect("$schema" in all).toBe(false);
});
