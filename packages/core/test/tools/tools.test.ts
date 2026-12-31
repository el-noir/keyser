import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { shellTool } from "../../src/tools/bash.ts";
import { detectShell, shellArgv } from "../../src/sandbox/shell.ts";
import { ALL_TOOLS, executeCalls, toolsFor, validateInput, type Tool, type ToolContext } from "../../src/tools/index.ts";
import { capOutput } from "../../src/tools/output.ts";
import { scan } from "../../src/tools/search.ts";
import { profile, tmp } from "../helpers.ts";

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

describe("Windows line endings", () => {
  test("read hides them and edit keeps them", async () => {
    const { cwd, call } = setup();
    writeFileSync(join(cwd, "w.txt"), "one\r\ntwo\r\nthree\r\n");
    expect((await call("read", { path: "w.txt" })).output).toBe("one\ntwo\nthree");
    const r = await call("edit", { path: "w.txt", old: "one\ntwo", new: "1\n2\nextra" });
    expect(r.isError).toBe(false);
    expect(readFileSync(join(cwd, "w.txt"), "utf8")).toBe("1\r\n2\r\nextra\r\nthree\r\n");
    await call("edit", { path: "w.txt", old: "three", new: "3\n4" });
    expect(readFileSync(join(cwd, "w.txt"), "utf8")).toBe("1\r\n2\r\nextra\r\n3\r\n4\r\n");
    await call("write", { path: "w.txt", content: "a\nb\n" });
    expect(readFileSync(join(cwd, "w.txt"), "utf8")).toBe("a\r\nb\r\n");
    await call("write", { path: "new.txt", content: "a\nb\n" });
    expect(readFileSync(join(cwd, "new.txt"), "utf8")).toBe("a\nb\n");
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

  test("the built-in scan gives the same answers without ripgrep", async () => {
    const { cwd } = tree();
    const root = cwd.replaceAll("\\", "/");
    expect(await scan({ pattern: "needle\\s*=", path: cwd, mode: "content" })).toEqual([`${root}/src/a.ts:1:const needle = 1;`, `${root}/src/b.py:1:needle = 3`]);
    expect(await scan({ pattern: "needle", path: join(cwd, "src"), glob: "*.py", mode: "content" })).toEqual([`${root}/src/b.py:1:needle = 3`]);
    expect(await scan({ path: cwd, glob: "*.ts", mode: "files" })).toEqual([`${root}/src/a.ts`]);
    expect(await scan({ path: cwd, glob: "src/*.py", mode: "files" })).toEqual([`${root}/src/b.py`]);
    expect(await scan({ pattern: "other", path: join(cwd, "src/a.ts"), mode: "content" })).toEqual([`${root}/src/a.ts:2:const other = 2;`]);
    await expect(scan({ pattern: "(", path: cwd, mode: "content" })).rejects.toThrow("Invalid regular expression");
  });

  test("in a git project the scan leaves ignored folders alone and still looks inside a nested project", async () => {
    const { cwd } = tree();
    const root = cwd.replaceAll("\\", "/");
    const git = (dir: string, ...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: dir, stdout: "ignore", stderr: "ignore" });
    if (git(cwd, "init", "-q").exitCode !== 0) return;
    mkdirSync(join(cwd, "build"), { recursive: true });
    mkdirSync(join(cwd, "vendor/inner"), { recursive: true });
    writeFileSync(join(cwd, ".gitignore"), "build/\n");
    writeFileSync(join(cwd, "build/out.js"), "needle\n");
    writeFileSync(join(cwd, "vendor/inner/c.ts"), "needle = 4\n");
    git(join(cwd, "vendor/inner"), "init", "-q");
    expect(await scan({ pattern: "needle", path: cwd, mode: "content" })).toEqual([`${root}/src/a.ts:1:const needle = 1;`, `${root}/src/b.py:1:needle = 3`, `${root}/vendor/inner/c.ts:1:needle = 4`]);
    expect(await scan({ path: cwd, glob: "*.js", mode: "files" })).toEqual([]);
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

describe("shell choice", () => {
  const files = (...present: string[]) => (p: string) => present.includes(p);
  const env = { ProgramFiles: "C:\\Program Files", PATH: "C:\\Windows\\System32;D:\\tools\\Git\\cmd;C:\\pw" };

  test("bash everywhere but Windows", () => {
    expect(detectShell("linux", {})).toEqual({ kind: "bash", path: "bash" });
    expect(shellArgv({ kind: "bash", path: "bash" }, "ls")).toEqual(["bash", "-c", "ls"]);
  });

  test("Windows prefers Git Bash, never the WSL launcher, and falls back to PowerShell", () => {
    const standard = "C:\\Program Files\\Git\\bin\\bash.exe";
    expect(detectShell("win32", env, files(standard))).toEqual({ kind: "bash", path: standard });
    const besideGit = "D:\\tools\\Git\\bin\\bash.exe";
    expect(detectShell("win32", env, files("D:\\tools\\Git\\cmd\\git.exe", besideGit))).toEqual({ kind: "bash", path: besideGit });
    expect(detectShell("win32", env, files("C:\\Windows\\System32\\bash.exe"))).toEqual({ kind: "powershell", path: "powershell.exe" });
    expect(detectShell("win32", env, files("C:\\pw\\pwsh.exe"))).toEqual({ kind: "powershell", path: "C:\\pw\\pwsh.exe" });
    expect(detectShell("win32", { ...env, KEYSER_SHELL: "powershell" }, files(standard)).kind).toBe("powershell");
    expect(detectShell("win32", { ...env, KEYSER_SHELL: "E:\\msys\\bash.exe" }, files())).toEqual({ kind: "bash", path: "E:\\msys\\bash.exe" });
  });

  test("PowerShell commands report failure and the tool says which shell it is", () => {
    const argv = shellArgv({ kind: "powershell", path: "pwsh.exe" }, "npm test");
    expect(argv.slice(0, -1)).toEqual(["pwsh.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"]);
    expect(argv.at(-1)).toContain("npm test\nif (-not $?)");
    expect(shellTool({ kind: "powershell", path: "pwsh.exe" }).spec.description).toContain("write PowerShell, not bash");
    expect(shellTool({ kind: "bash", path: "bash" }).spec.name).toBe("bash");
  });
});

// Runs on real Windows only: the GitHub Actions Windows job.
describe.skipIf(process.platform !== "win32")("PowerShell on Windows", () => {
  const ps = () => {
    const s = setup();
    const tool = shellTool(detectShell("win32", { ...process.env, KEYSER_SHELL: "powershell" }));
    const call = async (input: Record<string, unknown>) => (await executeCalls([{ id: "1", name: "bash", input }], [tool], s.ctx))[0]!;
    return { ...s, call };
  };

  test("runs commands in the working directory and reports exit codes", async () => {
    const { cwd, call } = ps();
    expect((await call({ command: "Write-Output hello; Set-Content -Path made.txt -Value x" })).output).toBe("hello");
    expect(existsSync(join(cwd, "made.txt"))).toBe(true);
    const bad = await call({ command: "cmd /c exit 3" });
    expect(bad.isError).toBe(true);
    expect(bad.output).toContain("[exit code 3]");
    expect((await call({ command: "Get-Item no-such-file-zzz" })).isError).toBe(true);
    // Quotes, several lines and non-ASCII text reach PowerShell as written.
    expect((await call({ command: 'Write-Output "two words" \'single\'\n$x = "caf\u00e9"\nWrite-Output "$x|done"' })).output).toBe("two words\nsingle\ncaf\u00e9|done");
  });

  test("kills a command at its timeout, children included", async () => {
    const { cwd, call } = ps();
    const started = Date.now();
    const r = await call({ command: "Write-Output started; cmd /c \"ping -n 30 127.0.0.1 >NUL & echo x > survived\"", timeout_sec: 2 });
    expect(Date.now() - started).toBeLessThan(15000);
    expect(r.output).toContain("Timed out after 2s");
    await Bun.sleep(1500);
    expect(existsSync(join(cwd, "survived"))).toBe(false);
  });
});

describe("pictures", () => {
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

  test("read returns a picture file as a picture for a model that can see", async () => {
    const { cwd, call } = setup({ vision: true });
    writeFileSync(join(cwd, "shot.png"), PNG);
    const r = await call("read", { path: "shot.png" });
    expect(r.isError).toBe(false);
    expect(r.output).toBe("shot.png: PNG picture, 1 KB.");
    expect(r.images).toEqual([{ mime: "image/png", data: PNG.toString("base64") }]);
  });

  test("a model that cannot see is told in words and sent no picture", async () => {
    const { cwd, call } = setup();
    writeFileSync(join(cwd, "shot.png"), PNG);
    const r = await call("read", { path: "shot.png" });
    expect(r.images).toBeUndefined();
    expect(r.output).toBe("shot.png: PNG picture, 1 KB.\n[A picture was returned, but this model cannot see pictures.]");
  });

  test("a file named like a picture that is not one is read as what it is", async () => {
    const { cwd, call } = setup({ vision: true });
    writeFileSync(join(cwd, "notes.png"), "just text\n");
    expect((await call("read", { path: "notes.png" })).output).toBe("just text");
  });

  test("a profile may name tools from outside the engine, and a typo is still caught", () => {
    expect(toolsFor(profile({ tools: ["read", "web_search"] })).map((t) => t.spec.name)).toEqual(["read"]);
    expect(() => toolsFor(profile({ tools: ["raed"] }))).toThrow('unknown tool "raed"');
  });
});
