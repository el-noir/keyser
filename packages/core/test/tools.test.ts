import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { exec } from "../src/tools/bash.ts";
import { ALL_TOOLS, executeCalls, toolsFor, validateInput, type Tool, type ToolContext } from "../src/tools/index.ts";
import { capOutput } from "../src/tools/output.ts";
import { searchCommand } from "../src/tools/search.ts";
import { profile, tmp } from "./helpers.ts";

function setup(over = {}) {
  const cwd = tmp();
  const ctx: ToolContext = { cwd, profile: profile(over), spillDir: join(cwd, ".spill") };
  const call = async (name: string, input: Record<string, unknown>) =>
    (await executeCalls([{ id: "1", name, input }], toolsFor(ctx.profile), ctx))[0]!;
  return { cwd, ctx, call };
}

describe("read", () => {
  test("pages through a file and says how to continue", async () => {
    const { cwd, call } = setup();
    writeFileSync(join(cwd, "a.txt"), Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") + "\n");
    const r = await call("read", { path: "a.txt", offset: 3, limit: 2 });
    expect(r.isError).toBe(false);
    expect(r.output).toBe("line 3\nline 4\n[lines 3-4 of 10. Read more with offset=5.]");
    expect((await call("read", { path: "a.txt" })).output.split("\n")).toHaveLength(10);
  });

  test("explains missing files, directories, binaries and bad offsets", async () => {
    const { cwd, call } = setup();
    writeFileSync(join(cwd, "bin"), Buffer.from([1, 0, 2]));
    writeFileSync(join(cwd, "a.txt"), "x\n");
    expect((await call("read", { path: "nope.txt" })).output).toBe("File not found: nope.txt");
    expect((await call("read", { path: "." })).output).toContain("is a directory");
    expect((await call("read", { path: "bin" })).output).toContain("binary");
    const past = await call("read", { path: "a.txt", offset: 9 });
    expect(past.isError).toBe(true);
    expect(past.output).toContain("has 1 lines");
  });
});

describe("write and edit", () => {
  test("write creates parent directories", async () => {
    const { cwd, call } = setup();
    const r = await call("write", { path: "deep/dir/f.txt", content: "a\nb\n" });
    expect(r.isError).toBe(false);
    expect(readFileSync(join(cwd, "deep/dir/f.txt"), "utf8")).toBe("a\nb\n");
  });

  test("edit replaces one exact match and reports the line", async () => {
    const { cwd, call } = setup();
    writeFileSync(join(cwd, "f.py"), "a = 1\nb = 2\nc = 3\n");
    const r = await call("edit", { path: "f.py", old: "b = 2", new: "b = $1 + $&" });
    expect(r.output).toBe("Edited f.py: 1 replacement, first at line 2.");
    expect(readFileSync(join(cwd, "f.py"), "utf8")).toBe("a = 1\nb = $1 + $&\nc = 3\n");
  });

  test("edit refuses ambiguous matches unless all is set", async () => {
    const { cwd, call } = setup();
    writeFileSync(join(cwd, "f.txt"), "x\nx\nx\n");
    const r = await call("edit", { path: "f.txt", old: "x", new: "y" });
    expect(r.isError).toBe(true);
    expect(r.output).toContain("matches 3 places");
    expect(readFileSync(join(cwd, "f.txt"), "utf8")).toBe("x\nx\nx\n");
    expect((await call("edit", { path: "f.txt", old: "x", new: "y", all: true })).output).toContain("3 replacements");
    expect(readFileSync(join(cwd, "f.txt"), "utf8")).toBe("y\ny\ny\n");
  });

  test("a failed match says what probably went wrong", async () => {
    const { cwd, call } = setup();
    writeFileSync(join(cwd, "f.txt"), "function go() {\n\treturn compute(1);\n}\n");
    const ws = await call("edit", { path: "f.txt", old: "function go() {\n    return compute(1);", new: "z" });
    expect(ws.output).toContain("different whitespace");
    const near = await call("edit", { path: "f.txt", old: "return compute(1);\n  // gone", new: "z" });
    expect(near.output).toContain("appears at line 2");
    expect((await call("edit", { path: "f.txt", old: "", new: "z" })).output).toContain("Use write");
  });
});

describe("search", () => {
  const tree = () => {
    const s = setup();
    mkdirSync(join(s.cwd, "src"));
    mkdirSync(join(s.cwd, "node_modules/pkg"), { recursive: true });
    writeFileSync(join(s.cwd, "src/a.ts"), "const needle = 1;\nconst other = 2;\n");
    writeFileSync(join(s.cwd, "src/b.py"), "needle = 3\n");
    writeFileSync(join(s.cwd, "node_modules/pkg/i.js"), "needle\n");
    return s;
  };

  test("finds content with relative paths and honours the glob", async () => {
    const { call } = tree();
    const all = await call("search", { pattern: "needle\\s*=" });
    expect(all.output.split("\n").sort()).toEqual(["src/a.ts:1:const needle = 1;", "src/b.py:1:needle = 3"]);
    expect((await call("search", { pattern: "needle", glob: "*.py", path: "src" })).output).toBe("src/b.py:1:needle = 3");
    expect((await call("search", { pattern: "absent_zzz" })).output).toBe("No matches.");
  });

  test("lists files", async () => {
    const { call } = tree();
    expect((await call("search", { mode: "files", glob: "*.ts" })).output).toBe("src/a.ts");
    expect((await call("search", {})).isError).toBe(true);
  });

  test("the grep and find fallback gives the same answers", async () => {
    const { cwd, ctx } = tree();
    const run = async (input: Parameters<typeof searchCommand>[0]) =>
      (await exec(searchCommand(input, false), { cwd, timeoutMs: 10_000, cap: 10_000, spillDir: ctx.spillDir })).output.trim().split("\n").sort();
    expect(await run({ pattern: "needle\\s*=", path: cwd, mode: "content" })).toEqual([`${cwd}/src/a.ts:1:const needle = 1;`, `${cwd}/src/b.py:1:needle = 3`]);
    expect(await run({ path: cwd, glob: "*.ts", mode: "files" })).toEqual([`${cwd}/src/a.ts`]);
  });
});

describe("bash", () => {
  test("returns output, and reports a failing exit code as an error", async () => {
    const { call } = setup();
    expect((await call("bash", { command: "echo out; echo err >&2" })).output).toBe("out\nerr");
    const bad = await call("bash", { command: "echo nope; exit 3" });
    expect(bad.isError).toBe(true);
    expect(bad.output).toBe("nope\n\n[exit code 3]");
    expect((await call("bash", { command: "true" })).output).toBe("(no output)");
  });

  test("kills a command at its timeout, children included", async () => {
    const { cwd, call } = setup();
    const started = Date.now();
    const r = await call("bash", { command: "echo started; (sleep 30; touch survived) & sleep 30", timeout_sec: 1 });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r.isError).toBe(true);
    expect(r.output).toContain("started");
    expect(r.output).toContain("Timed out after 1s");
    expect(existsSync(join(cwd, "survived"))).toBe(false);
  });

  test("does not wait for stdin or for a background process that holds the pipes", async () => {
    const { call } = setup();
    const started = Date.now();
    expect((await call("bash", { command: "cat; echo after" })).output).toBe("after");
    const r = await call("bash", { command: "sleep 8 & echo launched" });
    expect(r.output).toBe("launched");
    expect(Date.now() - started).toBeLessThan(4000);
  });

  test("caps huge output and spills the rest to a file", async () => {
    const { call, ctx } = setup({ toolOutputCap: 2000 });
    const r = await call("bash", { command: "seq 1 20000" });
    expect(r.output.length).toBeLessThan(2400);
    expect(r.output.startsWith("1\n2\n")).toBe(true);
    expect(r.output.trimEnd().endsWith("20000")).toBe(true);
    const path = /Full output: (\S+)/.exec(r.output)![1]!;
    expect(path.startsWith(ctx.spillDir)).toBe(true);
    expect(readFileSync(path, "utf8").split("\n").filter(Boolean)).toHaveLength(20000);
  });

  test("stops when the run is aborted", async () => {
    const { ctx } = setup();
    const abort = new AbortController();
    setTimeout(() => abort.abort(new Error("stop")), 200);
    const p = executeCalls([{ id: "1", name: "bash", input: { command: "sleep 30" } }], toolsFor(ctx.profile), { ...ctx, signal: abort.signal });
    await expect(p).rejects.toThrow("stop");
  });
});

describe("registry", () => {
  test("validates input before running a tool", () => {
    const schema = ALL_TOOLS.read!.spec.schema;
    expect(validateInput(schema, { path: "a" })).toBeUndefined();
    expect(validateInput(schema, {})).toContain('Missing required argument "path"');
    expect(validateInput(schema, { path: "a", offset: "3" })).toContain("must be an integer");
    expect(validateInput(schema, { path: "a", lines: 3 })).toContain('Unknown argument "lines"');
    expect(validateInput(schema, { __invalid_json: "{" })).toContain("not valid JSON");
  });

  test("unknown tools and crashes become error results", async () => {
    const { call } = setup();
    expect((await call("teleport", {})).output).toContain('Unknown tool "teleport"');
  });

  test("read-only calls run together; a state-changing call runs alone, in order", async () => {
    const log: string[] = [];
    const make = (name: string, readOnly: boolean): Tool => ({
      readOnly,
      spec: { name, description: "", schema: { type: "object", properties: {}, required: [], additionalProperties: false } },
      async run() {
        log.push(`start ${name}`);
        await new Promise((r) => setTimeout(r, 30));
        log.push(`end ${name}`);
        return name;
      },
    });
    const tools = [make("r1", true), make("r2", true), make("w", false), make("r3", true)];
    const { ctx } = setup();
    const results = await executeCalls(["r1", "r2", "w", "r3"].map((name, i) => ({ id: String(i), name, input: {} })), tools, ctx);
    expect(results.map((r) => r.output)).toEqual(["r1", "r2", "w", "r3"]);
    expect(log).toEqual(["start r1", "start r2", "end r1", "end r2", "start w", "end w", "start r3", "end r3"]);
  });

  test("capOutput keeps head and tail on line boundaries", () => {
    const dir = tmp();
    const text = Array.from({ length: 500 }, (_, i) => `row ${i}`).join("\n");
    const out = capOutput(text, 400, dir, "x");
    expect(out.startsWith("row 0\n")).toBe(true);
    expect(out.endsWith("row 499")).toBe(true);
    expect(out).toContain("characters omitted");
    expect(capOutput("short", 400, dir, "x")).toBe("short");
  });
});
