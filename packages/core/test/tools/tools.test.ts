import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { shellTool } from "../../src/tools/bash.ts";
import { detectShell, shellArgv } from "../../src/sandbox/shell.ts";
import { ALL_TOOLS, executeCalls, tidyCalls, toolsFor, validateInput, type Tool, type ToolContext } from "../../src/tools/index.ts";
import { capOutput, Output } from "../../src/tools/output.ts";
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
    const ws = await call("edit", { path: "f.txt", old: "function go() { return\ncompute(1);", new: "z" });
    expect(ws.output).toContain("different whitespace");
    const near = await call("edit", { path: "f.txt", old: "return compute(1);\n  // gone", new: "z" });
    expect(near.output).toContain("appears at line 2");
    expect((await call("edit", { path: "f.txt", old: "", new: "z" })).output).toContain("Use write");
  });
});

describe("edit, when only the spacing of `old` is wrong", () => {
  const edit = async (before: string, old: string, next: string) => {
    const { cwd, call } = setup();
    writeFileSync(join(cwd, "f"), before);
    const r = await call("edit", { path: "f", old, new: next });
    return { ...r, text: readFileSync(join(cwd, "f"), "utf8") };
  };

  test("spaces for tabs: the change goes in with tabs, also on lines further in than any that was there", async () => {
    const r = await edit("func go() {\n\tif a {\n\t\tb()\n\t}\n}\n", "    if a {\n        b()\n    }", "    if a {\n        for {\n            b()\n        }\n    }");
    expect(r.isError).toBe(false);
    expect(r.output).toContain("the file's own spacing was kept");
    expect(r.text).toBe("func go() {\n\tif a {\n\t\tfor {\n\t\t\tb()\n\t\t}\n\t}\n}\n");
  });

  test("a block copied too far to the left is put back where it belongs", async () => {
    const r = await edit("class A:\n    def go(self):\n        return 1\n", "def go(self):\n    return 1\n", "def go(self):\n    # two\n    return 2\n\ndef stop(self):\n    pass\n");
    expect(r.text).toBe("class A:\n    def go(self):\n        # two\n        return 2\n\n    def stop(self):\n        pass\n");
  });

  test("a space left over at the end of a line, in a file with Windows line endings", async () => {
    expect((await edit("a = 1  \r\nb = 2\r\nc = 3\r\n", "a = 1\nb = 2", "a = 1\nb = 5")).text).toBe("a = 1\r\nb = 5\r\nc = 3\r\n");
  });

  test("taking lines out takes their line breaks along", async () => {
    expect((await edit("x {\n\tone()\n\ttwo()\n}\n", "  one()\n", "")).text).toBe("x {\n\ttwo()\n}\n");
  });

  test("two spaces written for four, and a first line that was copied from its first letter on", async () => {
    expect((await edit("def f(a):\n    if a:  \n        one()\n", "def f(a):\n  if a:", "def f(a):\n  if a:\n    zero()")).text).toBe("def f(a):\n    if a:\n        zero()\n        one()\n");
    expect((await edit("def f(a):\n    if a:  \n        one()\n    end()\n", "if a:\n        one()", "if a:\n        one()\n    two()")).text).toBe("def f(a):\n    if a:\n        one()\n    two()\n    end()\n");
    expect((await edit("func f() {\n\tif a {\n\t\tone()\n\t}\n}\n", "if a {\n        one()\n    }", "if a {\n        one()\n    }\n    two()")).text).toBe("func f() {\n\tif a {\n\t\tone()\n\t}\n\ttwo()\n}\n");
  });

  test("the mark a file starts with stays when its first line is changed", async () => {
    expect((await edit("\uFEFFusing A; \r\nusing B;\r\n", "using A;\nusing B;", "using C;\nusing B;")).text).toBe("\uFEFFusing C;\r\nusing B;\r\n");
  });

  test("it is refused where the right depth can only be guessed", async () => {
    for (const [text, old, next] of [
      // Two spaces too few, or two for every four?
      ["    if a:\n        one()\n", "  if a: ", "  if a:\n    zero()"],
      // The depth of the second line was copied and that of the first was not, so a line with none could be either.
      ["    if a:  \n        one()\n", "if a:\n        one()", "if a:\n        one()\nelse:\n        two()"],
      // A tab and two spaces are not a level of anything.
      ["\t  go();\n\t  stop();\n", "  go();\n  stop();", "  go();\n    now();\n  stop();"],
    ] as const) {
      const r = await edit(text, old, next);
      expect(r.isError).toBe(true);
      expect(r.text).toBe(text);
    }
  });

  test("it is refused where it could mean two places, where the structure is another one, and where the words differ", async () => {
    for (const [text, old] of [
      ["\tgo();\n\tstop();\n  go();\n  stop();\n", "    go();\n    stop();"],
      ["if a:\n    b()\nc()\n", "if a:\n    b()\n    c()"],
      ["\tgo(1);\n", "  go(2);"],
      // The second place counts also when its lines stand at other depths.
      ["if (x) {\n    stop();\n}\n  if (x) {\n  stop();\n  }\n", "  if (x) {\n      stop();\n  }"],
    ] as const) {
      const r = await edit(text, old, "z");
      expect(r.isError).toBe(true);
      expect(r.text).toBe(text);
    }
  });
});

describe("files that are not plain UTF-8", () => {
  test("a file in an older way of writing letters keeps every byte that was not changed", async () => {
    const { cwd, call } = setup();
    writeFileSync(join(cwd, "old.txt"), Buffer.from("caf\u00e9 = 1\nna\u00efve = 2\n", "latin1"));
    expect((await call("read", { path: "old.txt" })).output).toBe("caf\u00e9 = 1\nna\u00efve = 2\n[This file is not UTF-8, so letters outside plain English may look wrong here. edit leaves them as they are.]");
    expect((await call("edit", { path: "old.txt", old: "= 1", new: "= 7" })).isError).toBe(false);
    expect(readFileSync(join(cwd, "old.txt"))).toEqual(Buffer.from("caf\u00e9 = 7\nna\u00efve = 2\n", "latin1"));
    const no = await call("edit", { path: "old.txt", old: "= 7", new: "= \u4f60" });
    expect(no.output).toContain("cannot hold some of the letters");
    expect((await call("write", { path: "old.txt", content: "caf\u00e9\n" })).isError).toBe(false);
    expect(readFileSync(join(cwd, "old.txt"))).toEqual(Buffer.from("caf\u00e9\n", "latin1"));
  });

  test("a UTF-8 file with a stray byte in it reads as UTF-8, takes any letter, and keeps the stray byte", async () => {
    const { cwd, call } = setup();
    const stray = Buffer.from([0xff, 10]);
    writeFileSync(join(cwd, "n.txt"), Buffer.concat([Buffer.from("na\u00efve \u4f60\nx\n"), stray]));
    expect((await call("read", { path: "n.txt" })).output).toBe("na\u00efve \u4f60\nx\n\uFFFD");
    expect((await call("edit", { path: "n.txt", old: "\u4f60\nx", new: "\u4f60\ncaf\u00e9 \u597d" })).isError).toBe(false);
    expect(readFileSync(join(cwd, "n.txt"))).toEqual(Buffer.concat([Buffer.from("na\u00efve \u4f60\ncaf\u00e9 \u597d\n"), stray]));
    await call("write", { path: "n.txt", content: "caf\u00e9 \u597d" });
    expect(readFileSync(join(cwd, "n.txt"), "utf8")).toBe("caf\u00e9 \u597d");
  });

  test("the two-byte files of Windows PowerShell can be read and changed, and stay what they are", async () => {
    const { cwd, call } = setup();
    writeFileSync(join(cwd, "ps.txt"), Buffer.from("\uFEFFone\r\ntwo\r\n", "utf16le"));
    expect((await call("read", { path: "ps.txt" })).output).toBe("one\ntwo");
    await call("edit", { path: "ps.txt", old: "two", new: "zw\u00f6lf" });
    expect(readFileSync(join(cwd, "ps.txt"), "utf16le")).toBe("\uFEFFone\r\nzw\u00f6lf\r\n");
  });

  test("the mark some files start with is hidden from the model and kept in the file", async () => {
    const { cwd, call } = setup();
    writeFileSync(join(cwd, "a.cs"), "\uFEFFusing A;\n");
    expect((await call("read", { path: "a.cs" })).output).toBe("using A;");
    await call("write", { path: "a.cs", content: "using B;\n" });
    expect(readFileSync(join(cwd, "a.cs"), "utf8")).toBe("\uFEFFusing B;\n");
  });
});

describe("what is in a file is not lost", () => {
  test("write does not replace what someone else changed since the model read it, until it has looked again", async () => {
    const { cwd, ctx } = setup();
    const seen = new Map<string, string>();
    const call = async (name: string, input: Record<string, unknown>) => (await executeCalls([{ id: "1", name, input }], toolsFor(ctx.profile), { ...ctx, seen }))[0]!;
    writeFileSync(join(cwd, "f.txt"), "mine\n");
    await call("read", { path: "f.txt" });
    writeFileSync(join(cwd, "f.txt"), "yours\n");
    const r = await call("write", { path: "f.txt", content: "new\n" });
    expect(r.isError).toBe(true);
    expect(r.output).toContain("has changed since you last read it");
    expect(readFileSync(join(cwd, "f.txt"), "utf8")).toBe("yours\n");
    await call("read", { path: "f.txt" });
    expect((await call("write", { path: "f.txt", content: "both\n" })).isError).toBe(false);
    // Its own writes and edits are not someone else's.
    expect((await call("edit", { path: "f.txt", old: "both", new: "all" })).isError).toBe(false);
    expect((await call("write", { path: "f.txt", content: "again\n" })).isError).toBe(false);

    // An edit does not show the model what else is new in the file, whether it worked or not.
    for (const old of ["gone", "yours"]) {
      writeFileSync(join(cwd, "f.txt"), "yours\nand more\n");
      expect((await call("edit", { path: "f.txt", old, new: "ours" })).isError).toBe(old === "gone");
      expect((await call("write", { path: "f.txt", content: "mine\n" })).output).toContain("has changed since you last read it");
      expect((await call("write", { path: "f.txt", content: "mine\n" })).isError).toBe(false);
    }
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a file that may be written and not read is left alone, in plain words", async () => {
    const { cwd, call } = setup();
    writeFileSync(join(cwd, "log"), "x\n", { mode: 0o200 });
    expect((await call("write", { path: "log", content: "y\n" })).output).toBe("log may not be written (EACCES).");
  });

  test("a full disk leaves a file as it was, and no empty one behind", async () => {
    const { cwd, call } = setup();
    writeFileSync(join(cwd, "f.txt"), "all of it\n");
    const some = await open(join(cwd, "f.txt"));
    const handle = Object.getPrototypeOf(some) as { write: (bytes: Buffer, at: number, length: number, to: number) => Promise<{ bytesWritten: number }> };
    await some.close();
    const real = handle.write;
    let room = 1;
    const full = spyOn(handle, "write").mockImplementation(async function (this: unknown, bytes, at, length, to) {
      if (room-- > 0) return real.call(this, bytes, at, Math.min(3, length), to);
      room = 9;
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    });
    try {
      const r = await call("edit", { path: "f.txt", old: "all", new: "nothing" });
      expect(r).toMatchObject({ isError: true, output: "The disk is full, so f.txt was left as it was. Free some space, or tell the user." });
    } finally {
      full.mockRestore();
    }
    expect(readFileSync(join(cwd, "f.txt"), "utf8")).toBe("all of it\n");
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

  test("when the run is stopped, what the command had printed is kept, and what was not begun says so", async () => {
    const { cwd, ctx } = setup();
    const abort = new AbortController();
    const calls = [
      { id: "1", name: "bash", input: { command: "echo first" } },
      { id: "2", name: "bash", input: { command: "echo so far; touch begun; sleep 30" } },
      { id: "3", name: "bash", input: { command: "touch never" } },
    ];
    const p = executeCalls(calls, toolsFor(ctx.profile), { ...ctx, signal: abort.signal });
    while (!existsSync(join(cwd, "begun"))) await Bun.sleep(10);
    await Bun.sleep(50);
    abort.abort();
    expect((await p).map((r) => r.output)).toEqual(["first", "so far\n\n[Interrupted before it finished.]", "Not run: the work was interrupted before this call."]);
    expect(existsSync(join(cwd, "never"))).toBe(false);
  });

  test("a letter that arrives in two pieces stays whole", async () => {
    const { call } = setup();
    expect((await call("bash", { command: "printf '\\xe2\\x82'; sleep 0.3; printf '\\xac 5'" })).output).toBe("\u20ac 5");
  });

  test("says so when the folder it works in is gone", async () => {
    const { ctx } = setup();
    const r = (await executeCalls([{ id: "1", name: "bash", input: { command: "ls" } }], toolsFor(ctx.profile), { ...ctx, cwd: join(ctx.cwd, "gone") }))[0]!;
    expect(r.output).toContain("no longer exists");
  });
});

describe("what a command prints", () => {
  const print = (out: Output, pieces: string[]) => {
    const take = out.from();
    for (const p of pieces) take(Buffer.from(p));
    return out.end();
  };

  test("the file stops growing at its limit, and the result says how much of it is there", () => {
    const dir = tmp();
    const piece = "0123456789abcde\n".repeat(64 * 1024);
    const shown = print(new Output(2000, dir), [...Array(130).fill(piece), "the end\n"]);
    const path = /The first 100 MB: (\S+)/.exec(shown)![1]!;
    expect(statSync(path).size).toBe(100 * 1024 * 1024);
    expect(shown.length).toBeLessThan(2400);
    expect(shown.endsWith("the end\n")).toBe(true);
    rmSync(dir, { recursive: true });
  });

  test("without a place for the file the start and the end are still there", () => {
    const nowhere = join(tmp(), "file");
    writeFileSync(nowhere, "");
    const shown = print(new Output(20, nowhere), ["start-----", "middle".repeat(10), "-------end"]);
    expect(shown).toBe("start-----\n\n[... 60 characters omitted. ...]\n-------end");
    expect(capOutput("start".repeat(20), 20, nowhere, "x")).toContain("80 characters omitted. ...]");
  });
});

describe("registry", () => {
  test("validates input before running a tool", () => {
    const schema = ALL_TOOLS.read!.spec.schema;
    expect(validateInput(schema, { path: "a" })).toBeUndefined();
    expect(validateInput(schema, {})).toContain('Missing required argument "path"');
    expect(validateInput(schema, { path: "a", offset: "3" })).toContain("must be an integer");
    expect(validateInput(schema, { path: "a", lines: 3 })).toContain('Unknown argument "lines"');
    expect(validateInput(schema, { __invalid_json: "{" })).toContain("not valid JSON. Send the call again with a valid JSON object. You sent: {");
  });

  test("a number, a yes or no and a text in the wrong kind of quotes are taken as what they plainly are", () => {
    const tidied = (name: string, input: Record<string, unknown>) => {
      const call = { id: "1", name, input };
      tidyCalls([call], Object.values(ALL_TOOLS));
      return call.input;
    };
    expect(tidied("read", { path: 5, offset: "3", limit: " 20 " })).toEqual({ path: "5", offset: 3, limit: 20 });
    expect(tidied("edit", { all: "True", old: "3" })).toEqual({ all: true, old: "3" });
    expect(tidied("read", { offset: "three", limit: "1.5", other: "1" })).toEqual({ offset: "three", limit: "1.5", other: "1" });
    // As numbers these are no longer what was written: 1.10 is 1.1, and the long one ends in other digits.
    expect(tidied("write", { path: 1.1, content: 12345678901234567890 })).toEqual({ path: 1.1, content: 12345678901234567890 });
    expect(tidied("teleport", { a: 1 })).toEqual({ a: 1 });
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
