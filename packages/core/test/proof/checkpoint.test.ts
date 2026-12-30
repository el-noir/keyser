import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Agent } from "../../src/loop/agent.ts";
import { CheckpointStore } from "../../src/proof/checkpoint.ts";
import { toolsFor } from "../../src/tools/index.ts";
import { profile, ScriptedProvider, tmp, type Step } from "../helpers.ts";

function make(steps: Step[]) {
  const cwd = tmp();
  const provider = new ScriptedProvider(steps);
  const p = profile();
  const checkpoints = new CheckpointStore(join(cwd, ".cp"));
  const agent = new Agent({ provider, profile: p, model: "t/x", system: "S", tools: toolsFor(p), cwd, spillDir: join(cwd, ".spill"), checkpoints });
  const read = (name: string) => readFileSync(join(cwd, name), "utf8");
  return { cwd, provider, agent, checkpoints, read };
}

describe("checkpoints", () => {
  test("each turn that changes files is one checkpoint, and undo walks back through them", async () => {
    const t = make([
      { calls: [{ name: "edit", input: { path: "a.txt", old: "one", new: "ONE" } }, { name: "write", input: { path: "new/b.txt", content: "created\n" } }] },
      { calls: [{ name: "read", input: { path: "a.txt" } }] },
      { calls: [{ name: "edit", input: { path: "a.txt", old: "ONE", new: "uno" } }, { name: "edit", input: { path: "a.txt", old: "two", new: "dos" } }] },
      { text: "done" },
    ]);
    writeFileSync(join(t.cwd, "a.txt"), "one\ntwo\n");
    chmodSync(join(t.cwd, "a.txt"), 0o640);
    await t.agent.run("go");
    expect(t.read("a.txt")).toBe("uno\ndos\n");
    // The read-only turn left no checkpoint.
    expect(t.checkpoints.list().map((c) => [c.label, c.files.length])).toEqual([["turn 1", 2], ["turn 3", 1]]);

    const second = t.agent.undo()!;
    expect(second.checkpoint.label).toBe("turn 3");
    expect(second.restored).toEqual([join(t.cwd, "a.txt")]);
    // Both edits of that turn are undone together: the file is as it was when the turn began.
    expect(t.read("a.txt")).toBe("ONE\ntwo\n");

    const first = t.agent.undo()!;
    expect(first.deleted).toEqual([join(t.cwd, "new/b.txt")]);
    expect(t.read("a.txt")).toBe("one\ntwo\n");
    if (process.platform !== "win32") expect(statSync(join(t.cwd, "a.txt")).mode & 0o777).toBe(0o640);
    expect(existsSync(join(t.cwd, "new/b.txt"))).toBe(false);
    expect(t.agent.undo()).toBeUndefined();
    expect(t.checkpoints.list()).toEqual([]);
  });

  test("the model is told about an undo before its next call", async () => {
    const t = make([{ calls: [{ name: "write", input: { path: "x.txt", content: "v2" } }] }, { text: "wrote it" }, { text: "understood" }]);
    writeFileSync(join(t.cwd, "x.txt"), "v1");
    await t.agent.run("change x");
    t.agent.undo();
    expect(t.read("x.txt")).toBe("v1");
    await t.agent.run("what now?");
    const sent = t.provider.requests[2]!.messages.filter((m) => m.role === "user").map((m) => m.text);
    expect(sent).toHaveLength(3);
    expect(sent[1]).toContain("The user undid your file changes from turn 1");
    expect(sent[1]).toContain(`${join(t.cwd, "x.txt")} (restored)`);
  });

  test("a failed edit saves nothing, and a deleted file comes back", async () => {
    const t = make([{ calls: [{ name: "edit", input: { path: "a.txt", old: "absent", new: "x" } }] }, { calls: [{ name: "edit", input: { path: "a.txt", old: "keep", new: "gone" } }, { name: "bash", input: { command: "rm a.txt" } }] }, { text: "done" }]);
    writeFileSync(join(t.cwd, "a.txt"), "keep\n");
    await t.agent.run("go");
    expect(existsSync(join(t.cwd, "a.txt"))).toBe(false);
    expect(t.checkpoints.list()).toHaveLength(1);
    t.agent.undo();
    expect(t.read("a.txt")).toBe("keep\n");
  });

  test("a new store picks up the checkpoints an earlier session left", () => {
    const dir = tmp();
    const file = join(dir, "f.txt");
    writeFileSync(file, "before");
    const a = new CheckpointStore(join(dir, "cp"));
    a.begin("turn 1");
    a.save(file);
    a.save(file);
    writeFileSync(file, "after");
    const b = new CheckpointStore(join(dir, "cp"));
    expect(b.list()).toHaveLength(1);
    b.begin("turn 2");
    mkdirSync(join(dir, "sub"));
    b.save(join(dir, "sub", "g.txt"));
    writeFileSync(join(dir, "sub", "g.txt"), "new");
    expect(b.list().map((c) => c.id)).toEqual([1, 2]);
    expect(b.undo()!.deleted).toEqual([join(dir, "sub", "g.txt")]);
    expect(b.undo()!.restored).toEqual([file]);
    expect(readFileSync(file, "utf8")).toBe("before");
  });
});
