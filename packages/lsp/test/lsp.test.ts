import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeDir } from "../../core/test/helpers.ts";
import { ALL_TOOLS } from "@agent-harness/core/tools/index.ts";
import type { ToolContext } from "@agent-harness/core/tools/types.ts";
import { findServer, LspHub, SERVERS, type ServerSpec } from "../src/client.ts";
import { formatProblems, locate, lspTool, withProblems } from "../src/tool.ts";
import { HELPER_BRIEF, taskTool } from "@agent-harness/tools/task.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "lsp-server.ts");
const fake = (...args: string[]): ServerSpec => ({ language: "Fake", ids: { ".fk": "fake" }, commands: [["bun", FIXTURE, ...args]], install: "install fake-ls" });
const hubs: LspHub[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const hub of hubs.splice(0)) hub.close();
  for (const d of dirs.splice(0)) removeDir(d);
});
function project(files: Record<string, string>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "keyser-lsp-")));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const ctx = { cwd: dir, profile: {}, spillDir: join(dir, ".spill") } as unknown as ToolContext;
  const hub = (options: ConstructorParameters<typeof LspHub>[1]) => { const h = new LspHub(dir, options); hubs.push(h); return h; };
  return { dir, ctx, hub };
}
const text = async (out: Promise<string | { text: string }>) => {
  const r = await out;
  return typeof r === "string" ? r : r.text;
};

describe.each([["reports in its own time", []], ["answers on request", ["--pull"]]])("a language server that %s", (_name, args) => {
  test("edits come back with the errors they left, and say nothing once the file is clean", async () => {
    const p = project({ "a.fk": "def start\nok\n" });
    const hub = p.hub({ specs: [fake(...args)] });
    const edit = withProblems(ALL_TOOLS.edit!, hub);
    const broken = await text(edit.run({ path: "a.fk", old: "ok", new: "BUG one\nWARN two\nBUG three" }, p.ctx));
    // Errors only, and each on one line however the server wrapped it.
    expect(broken).toEndWith("\n\nThe language server reports 2 errors in this file now:\nline 2: error: BUG is not allowed here\nline 4: error: BUG is not allowed here");
    expect(broken).toStartWith("Edited a.fk");
    const fixed = await text(edit.run({ path: "a.fk", old: "BUG one", new: "fine" }, p.ctx));
    expect(fixed).toContain("reports 1 error in this file now:\nline 4:");
    expect(await text(edit.run({ path: "a.fk", old: "BUG three", new: "fine" }, p.ctx))).not.toContain("language server");
    // A new file is checked too, and a file no server handles is left alone.
    const write = withProblems(ALL_TOOLS.write!, hub);
    expect(await text(write.run({ path: "b.fk", content: "def other\nBUG\n" }, p.ctx))).toContain("line 2: error: BUG is not allowed here");
    expect(await text(write.run({ path: "notes.txt", content: "BUG" }, p.ctx))).not.toContain("language server");
  }, 40_000);

  test("lsp answers where a name is defined and used, outlines a file, and lists what is wrong", async () => {
    const p = project({ "a.fk": "def start\ncall helper\nWARN here\n", "b.fk": "def helper\ncall helper again\nBUG\n" });
    const hub = p.hub({ specs: [fake(...args)] });
    const lsp = lspTool(hub);
    const run = (input: Record<string, unknown>) => text(lsp.run(input, p.ctx));
    expect(await run({ action: "diagnostics", path: "b.fk" })).toBe("line 3: error: BUG is not allowed here");
    expect(await run({ action: "diagnostics", path: "a.fk" })).toBe("line 3: warning: WARN looks odd");
    expect(await run({ action: "definition", path: "a.fk", symbol: "helper" })).toBe("1 definition:\nb.fk:1: def helper");
    expect(await run({ action: "references", path: "b.fk", symbol: "helper", line: 2 })).toBe("3 places:\na.fk:2: call helper\nb.fk:1: def helper\nb.fk:2: call helper again");
    expect(await run({ action: "hover", path: "a.fk", symbol: "start" })).toBe("symbol start");
    expect(await run({ action: "symbols", path: "b.fk" })).toBe("function helper  :1");
    expect(await run({ action: "symbols", symbol: "help" })).toBe("function helper  b.fk:1");
    await expect(lsp.run({ action: "definition", path: "a.fk", symbol: "nowhere" }, p.ctx)).rejects.toThrow('"nowhere" does not appear in a.fk.');
    await expect(lsp.run({ action: "definition", path: "a.fk", symbol: "helper", line: 1 }, p.ctx)).rejects.toThrow('"helper" is not on line 1 of a.fk.');
    await expect(lsp.run({ action: "rename", path: "a.fk" }, p.ctx)).rejects.toThrow("action must be");
    await expect(lsp.run({ action: "hover", path: "gone.fk", symbol: "x" }, p.ctx)).rejects.toThrow("File not found: gone.fk");
  }, 40_000);
});

test("a missing server says how to get one, a server that dies does not break the edit, and a no from the user keeps it off", async () => {
  const p = project({ "a.fk": "BUG\n", "main.go": "package main\n" });
  const none: ServerSpec = { language: "Fake", ids: { ".fk": "fake" }, commands: [["keyser-no-such-language-server"]], install: "install fake-ls" };
  await expect(lspTool(p.hub({ specs: [none] })).run({ action: "diagnostics", path: "a.fk" }, p.ctx)).rejects.toThrow("No Fake language server is installed, so use search and read instead. To get one: install fake-ls");
  expect(p.hub({ specs: [none] }).available()).toEqual([]);
  // Installed and used here counts; installed for a language the project does not use does not.
  expect(p.hub({ specs: [fake(), { ...fake(), language: "Other", ids: { ".zz": "zz" } }, { ...fake(), language: "Marked", ids: { ".zz": "zz" }, markers: ["main.go"] }] }).available()).toEqual(["Fake", "Marked"]);
  await expect(lspTool(p.hub({ specs: [] })).run({ action: "diagnostics", path: "a.fk" }, p.ctx)).rejects.toThrow("No language server handles a.fk");

  const dies: ServerSpec = { ...none, commands: [["bun", "-e", "process.exit(3)"]] };
  const edit = withProblems(ALL_TOOLS.edit!, p.hub({ specs: [dies] }));
  expect(await text(edit.run({ path: "a.fk", old: "BUG", new: "BUG BUG" }, p.ctx))).toBe("Edited a.fk: 1 replacement, first at line 1.");

  const asked: string[] = [];
  const refused = p.hub({ specs: [fake()], allow: async (language) => { asked.push(language); return false; } });
  expect(await text(withProblems(ALL_TOOLS.edit!, refused).run({ path: "a.fk", old: "BUG BUG", new: "BUG" }, p.ctx))).not.toContain("language server");
  await expect(lspTool(refused).run({ action: "diagnostics", path: "a.fk" }, p.ctx)).rejects.toThrow("was not started for this project");
  // Asked once, not once per file.
  expect(asked).toEqual(["Fake"]);
  expect(refused.running()).toEqual([]);
}, 40_000);

test("a server that says nothing holds up one edit for a moment, and no stop at all", async () => {
  const p = project({ "a.fk": "one\n" });
  const silent: ServerSpec = { language: "Silent", ids: { ".fk": "fake" }, commands: [["bun", "-e", "setInterval(() => {}, 1000)"]], install: "" };
  const hub = p.hub({ specs: [silent] });
  const edit = withProblems(ALL_TOOLS.edit!, hub, 600);
  const took = async (work: Promise<unknown>) => { const began = performance.now(); await work.catch(() => {}); return performance.now() - began; };
  expect(await took(edit.run({ path: "a.fk", old: "one", new: "two" }, p.ctx))).toBeGreaterThan(550);
  expect(await took(edit.run({ path: "a.fk", old: "two", new: "three" }, p.ctx))).toBeLessThan(400);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 50);
  expect(await took(lspTool(hub).run({ action: "symbols", path: "a.fk" }, { ...p.ctx, signal: stop.signal }))).toBeLessThan(1000);
});

test("what commands did to open files reaches the server before the next question", async () => {
  const p = project({ "a.fk": "def first\n", "b.fk": "def other\n" });
  const lsp = lspTool(p.hub({ specs: [fake("--pull")] }));
  const names = async () => { await lsp.run({ action: "symbols", path: "b.fk" }, p.ctx); return text(lsp.run({ action: "symbols", symbol: "s" }, p.ctx)); };
  await lsp.run({ action: "symbols", path: "a.fk" }, p.ctx);
  expect(await names()).toContain("first");
  writeFileSync(join(p.dir, "a.fk"), "def second\n");
  expect(await names()).toBe("function second  a.fk:1");
  removeDir(join(p.dir, "a.fk"));
  expect(await names()).toBe('Nothing named like "s" was found in the project.');
}, 20_000);

test("an error that is mended is not shown again, whoever mended it and whatever became of the server", async () => {
  const p = project({ "a.fk": "fine\n", "b.fk": "BUG\n" });
  const hub = p.hub({ specs: [fake("--slow")] });
  const lsp = lspTool(hub);
  const wrong = (path: string) => text(lsp.run({ action: "diagnostics", path }, p.ctx));
  expect(await wrong("b.fk")).toBe("line 1: error: BUG is not allowed here");
  expect(await wrong("a.fk")).toBe("No errors or warnings in this file.");
  // A command mends b.fk, and the server hears of it with a question about another file.
  writeFileSync(join(p.dir, "b.fk"), "mended\n");
  await lsp.run({ action: "symbols", path: "a.fk" }, p.ctx);
  expect(await wrong("b.fk")).toBe("No errors or warnings in this file.");
  // A file that became a folder is no reason to say nothing about the others.
  removeDir(join(p.dir, "b.fk"));
  mkdirSync(join(p.dir, "b.fk"));
  writeFileSync(join(p.dir, "a.fk"), "BUG\n");
  expect(await wrong("a.fk")).toBe("line 1: error: BUG is not allowed here");
  // The server dies of the text that mends it. What it said of the text before is not passed on.
  const edit = withProblems(ALL_TOOLS.edit!, hub);
  expect(await text(edit.run({ path: "a.fk", old: "BUG", new: "CRASH" }, p.ctx))).not.toContain("language server");
}, 20_000);

test("a server that answers and never reports holds up one edit for its whole time, and the next ones for a moment", async () => {
  const p = project({ "a.fk": "one\n" });
  const edit = withProblems(ALL_TOOLS.edit!, p.hub({ specs: [fake("--mute")] }), 3000);
  const took = async (old: string, now: string) => { const began = performance.now(); await edit.run({ path: "a.fk", old, new: now }, p.ctx); return performance.now() - began; };
  expect(await took("one", "two")).toBeGreaterThan(2900);
  expect(await took("two", "three")).toBeLessThan(1500);
}, 20_000);

test("TypeScript 7 serves from its own tsc; an older tsc is passed over for typescript-language-server", () => {
  const p = project({});
  const ts = SERVERS.find((s) => s.language === "TypeScript")!;
  const bin = join(p.dir, "node_modules", ".bin");
  const exe = (name: string) => (process.platform === "win32" ? `${name}.cmd` : name);
  const install = (version: string) => {
    mkdirSync(join(p.dir, "node_modules", "typescript", "bin"), { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(p.dir, "node_modules", "typescript", "package.json"), JSON.stringify({ name: "typescript", version }));
    writeFileSync(join(bin, exe("tsc")), process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n", { mode: 0o755 });
  };
  const env = { PATH: "" };
  expect(findServer(ts, p.dir, env)).toBeUndefined();
  install("5.9.3");
  expect(findServer(ts, p.dir, env)).toBeUndefined();
  writeFileSync(join(bin, exe("typescript-language-server")), process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n", { mode: 0o755 });
  expect(findServer(ts, p.dir, env)).toEqual([join(bin, exe("typescript-language-server")), "--stdio"]);
  install("7.1.2");
  expect(findServer(ts, p.dir, env)).toEqual([join(bin, exe("tsc")), "--lsp", "--stdio"]);
});

test("a symbol is found by its text, as a whole word, on the line given or the first that has it", () => {
  const source = "const total = 1;\nfunction totals() { return total; }\n";
  expect(locate(source, "total")).toEqual({ line: 1, column: 7 });
  expect(locate(source, "total", 2)).toEqual({ line: 2, column: 28 });
  expect(locate(source, "totals")).toEqual({ line: 2, column: 10 });
  expect(locate(source, "missing")).toBeUndefined();
  expect(locate(source, "total", 9)).toBeUndefined();
  expect(formatProblems([{ line: 9, column: 1, severity: 2, message: "w" }, { line: 3, column: 1, severity: 1, message: "e" }], 1)).toEqual(["line 3: error: e"]);
});

test("task hands the helper the whole prompt and returns only its findings", async () => {
  const seen: string[] = [];
  const ctx = {} as ToolContext;
  const task = taskTool(async (prompt) => { seen.push(prompt); return { text: " The gate lives in gate.ts:43. ", status: "done", turns: 4 }; });
  expect(task.readOnly).toBe(true);
  expect(await text(task.run({ description: "Find the gate", prompt: "Find where the completion gate is defined and report the file and line." }, ctx))).toBe("The gate lives in gate.ts:43.");
  expect(seen[0]).toBe(`${HELPER_BRIEF}Find where the completion gate is defined and report the file and line.`);
  await expect(task.run({ description: "x", prompt: "find it" }, ctx)).rejects.toThrow("The prompt is too short");
  const cut = taskTool(async () => ({ text: "Half an answer", status: "max_turns", turns: 40 }));
  expect(await text(cut.run({ description: "x", prompt: "Look through every file for uses of the old API." }, ctx))).toBe("[The helper stopped early (max turns) after 40 steps. Its last words follow; treat them as unfinished.]\nHalf an answer");
  await expect(taskTool(async () => ({ text: "", status: "error", turns: 1, error: "HTTP 500" })).run({ description: "x", prompt: "Look through every file for uses of the old API." }, ctx)).rejects.toThrow("The helper stopped without an answer (HTTP 500).");
  await expect(taskTool(async () => ({ text: "", status: "aborted", turns: 1 })).run({ description: "x", prompt: "Look through every file for uses of the old API." }, ctx)).rejects.toThrow("interrupted");
});
