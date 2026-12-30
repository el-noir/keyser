import { expect, test } from "bun:test";
import { needsApproval, nextMode } from "../src/approvals.ts";
import { recap, usageLine } from "../src/app.ts";
import { COMMANDS, parseCommand } from "../src/slash.ts";
import { ToolCard, describeCall, diffLines } from "../src/toolcard.ts";

const plain = (rows: string[]) => rows.map((r) => r.replace(/\x1b\[[0-9;]*m/g, ""));

test("ask mode asks for everything, full-auto for nothing", () => {
  for (const tool of ["write", "edit", "bash"]) {
    expect(needsApproval("ask", tool, true)).toBe(true);
    expect(needsApproval("full-auto", tool, false)).toBe(false);
  }
});

test("auto-edit lets file edits through, and commands only when they are sandboxed", () => {
  expect(needsApproval("auto-edit", "write", false)).toBe(false);
  expect(needsApproval("auto-edit", "edit", false)).toBe(false);
  expect(needsApproval("auto-edit", "bash", true)).toBe(false);
  expect(needsApproval("auto-edit", "bash", false)).toBe(true);
  // A tool this version does not know is treated like a command.
  expect(needsApproval("auto-edit", "deploy", false)).toBe(true);
});

test("Shift+Tab goes round the three modes", () => {
  expect(nextMode("ask")).toBe("auto-edit");
  expect(nextMode("auto-edit")).toBe("full-auto");
  expect(nextMode("full-auto")).toBe("ask");
});

test("slash commands parse with their argument, and /exit means /quit", () => {
  expect(parseCommand("/model lab/model-b")).toMatchObject({ command: { name: "model" }, arg: "lab/model-b" });
  expect(parseCommand("/exit")?.command.name).toBe("quit");
  expect(parseCommand("/nope")).toBeUndefined();
  expect(new Set(COMMANDS.map((c) => c.name)).size).toBe(COMMANDS.length);
});

test("a tool card says what ran and shows an edit as a diff", () => {
  expect(describeCall("bash", { command: "bun  test\n--watch" })).toBe("$ bun test --watch");
  expect(diffLines("edit", { path: "a.ts", old: "one\ntwo", new: "three" })).toEqual([{ sign: "-", text: "one" }, { sign: "-", text: "two" }, { sign: "+", text: "three" }]);
  const card = new ToolCard("edit", { path: "a.ts", old: "one", new: "two" });
  expect(plain(card.render(60))).toEqual([" • edit a.ts", "   - one", "   + two"]);
  card.finish({ id: "1", name: "edit", output: "ok", isError: false });
  expect(plain(card.render(60))[0]).toBe(" ✓ edit a.ts");
});

test("a long diff is cut, a failure shows its first lines, and a declined call says so", () => {
  const long = new ToolCard("write", { path: "big.txt", content: Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n") });
  const rows = plain(long.render(60));
  expect(rows).toHaveLength(14);
  expect(rows.at(-1)).toBe("   … 28 more lines");

  const failed = new ToolCard("bash", { command: "false" });
  failed.finish({ id: "1", name: "bash", output: "exit code 1\nboom", isError: true });
  expect(plain(failed.render(60))).toEqual([" ✗ $ false", "   exit code 1", "   boom"]);

  const declined = new ToolCard("bash", { command: "rm -rf build" });
  declined.finish({ id: "2", name: "bash", output: "The user declined this call, so it was not run.", isError: true });
  expect(plain(declined.render(60))).toEqual([" ○ $ rm -rf build", "   declined"]);
});

test("no row is wider than the terminal", () => {
  const card = new ToolCard("write", { path: "x".repeat(200), content: "y".repeat(300) });
  for (const row of plain(card.render(40))) expect(row.length).toBeLessThanOrEqual(40);
});

test("usage adds up every agent used, and leaves the cost out when no price is known", () => {
  const s = (input: number, output: number, cost: number | null) => ({ model: "m", stop: "done" as const, turns: 1, input_tokens: input, output_tokens: output, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: cost, duration_ms: 1 });
  expect(usageLine([s(1500, 200, null)])).toBe("1.5k in · 200 out");
  expect(usageLine([s(1500, 200, 0.01), s(2_000_000, 300, 0.02)])).toBe("2.0M in · 500 out · $0.0300");
});

test("the recap of a continued conversation drops the instructions in front of the first message", () => {
  const lines = plain(recap([
    { role: "user", text: "# AGENTS.md\nrules\n\nfix the test" },
    { role: "assistant", text: "", toolCalls: [{ id: "1", name: "read", input: {} }] },
    { role: "tool", results: [] },
    { role: "assistant", text: "Fixed it.", toolCalls: [] },
  ]));
  expect(lines).toEqual(["› fix the test", "  Fixed it."]);
});
