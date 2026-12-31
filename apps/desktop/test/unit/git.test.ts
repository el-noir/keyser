import { expect, test } from "bun:test";
import { parseDiff, parseStatus } from "../../src/main/git.ts";
import { markChanges, type Marked } from "../../src/renderer/lib/intraline.ts";

test("status names each file once, with spaces and all", () => {
  expect(parseStatus(" M src/a b.ts\0?? new.ts\0D  old.ts\0AM both.ts\0")).toEqual([
    { path: "src/a b.ts", mark: "M", tracked: true }, { path: "new.ts", mark: "A", tracked: false }, { path: "old.ts", mark: "D", tracked: true }, { path: "both.ts", mark: "A", tracked: true },
  ]);
});

test("a diff keeps the line numbers of both sides", () => {
  const diff = parseDiff("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -3,3 +3,4 @@ function\n same\n-old\n+new\n+--- more\n last\r\n@@ -20 +21 @@\n-a\n+b\n\\ No newline at end of file\n");
  expect(diff).toEqual([
    [{ sign: " ", line: 3, text: "same" }, { sign: "-", line: 4, text: "old" }, { sign: "+", line: 4, text: "new" }, { sign: "+", line: 5, text: "--- more" }, { sign: " ", line: 6, text: "last" }],
    [{ sign: "-", line: 20, text: "a" }, { sign: "+", line: 21, text: "b" }],
  ]);
});

test("only the changed part of a line is marked, and only when the lines are alike", () => {
  const mark = (...rows: Marked[]) => markChanges(rows);
  const [a, b] = mark({ sign: "-", text: "sum + item.price," }, { sign: "+", text: "sum + item.price * item.quantity," });
  expect(a!.mark).toBeUndefined();
  expect(b!.text.slice(...b!.mark!)).toBe(" * item.quantity");
  expect(mark({ sign: "-", text: "return one;" }, { sign: "+", text: "const x = 5" }).every((r) => !r.mark)).toBe(true);
  expect(mark({ sign: "-", text: "a b c" }, { sign: "+", text: "a b d" }, { sign: "+", text: "e" }).every((r) => !r.mark)).toBe(true);
});
