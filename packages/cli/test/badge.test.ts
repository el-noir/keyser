import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { badgeFiles, badgeHtml, badgeMarkdown } from "../src/proof/badge.ts";
import { receiptMarkdown, type Receipt } from "../src/proof/receipt.ts";
import { replayHtml } from "../src/proof/replay.ts";

const receipt = (result: Receipt["result"]): Receipt => ({ result, task: "Fix total()", model: "lab/small", files: [{ path: "price.js", status: "changed", added: 1, removed: 1 }], ran: [], pictures: 0, steps: 4, costUsd: null, seconds: 2, time: "2027-01-01T00:00:00.000Z", ...(result === "unverified" ? { why: "nothing was run" } : {}) });

test("the badge pictures in assets/badges are the ones the program makes", () => {
  const dir = join(import.meta.dir, "..", "..", "..", "assets", "badges");
  const files = badgeFiles();
  expect(readdirSync(dir).sort()).toEqual(Object.keys(files).sort());
  for (const [name, svg] of Object.entries(files)) expect(readFileSync(join(dir, name), "utf8")).toBe(svg);
  expect(files["proved.svg"]).toContain(">proved, test first<");
  expect(files["checked.svg"]).toContain(">checked<");
});

test("only proved work carries a badge, and the badge says no more than the receipt does", () => {
  expect(badgeMarkdown("fail-first")).toBe("[![Proved by Keyser](https://raw.githubusercontent.com/el-noir/keyser/main/assets/badges/proved.svg)](https://github.com/el-noir/keyser)");
  expect(badgeMarkdown("proved")).toContain("[![Checked by Keyser](");
  expect(badgeMarkdown("unverified")).toBe("");
  expect(badgeHtml("unverified")).toBe("");

  expect(receiptMarkdown(receipt("fail-first")).trimEnd().split("\n").at(-1)).toBe(badgeMarkdown("fail-first"));
  expect(receiptMarkdown(receipt("proved"))).toContain("checked.svg");
  expect(receiptMarkdown(receipt("unverified"))).not.toContain("badges/");
  // The badge can be left out.
  expect(receiptMarkdown(receipt("fail-first"), false)).not.toContain("badges/");
});

test("the replay page carries the badge inside itself, so it shows with no network", () => {
  const events = [{ t: "2027-01-01T00:00:00.000Z", type: "user", text: "Fix total()" }];
  const proved = replayHtml(events, { text: "Receipt", result: "fail-first" });
  expect(proved).toContain("Proved by Keyser");
  expect(proved).toContain("https://github.com/el-noir/keyser");
  expect(proved).not.toContain("raw.githubusercontent.com");
  expect(replayHtml(events, { text: "Receipt", result: "unverified" })).not.toContain("by Keyser");
});
