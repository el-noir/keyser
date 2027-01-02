// The record of a session, where it cannot be written.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeDir, tmp } from "../../core/test/helpers.ts";
import { SessionTrace, workFolder } from "../src/session/trace.ts";

const dirs: string[] = [];
const kept = process.env.KEYSER_HOME;
afterEach(() => {
  dirs.splice(0).forEach(removeDir);
  if (kept === undefined) delete process.env.KEYSER_HOME;
  else process.env.KEYSER_HOME = kept;
});

test("a record that cannot be written is mentioned once and stops nothing", () => {
  const dir = tmp("keyser-trace-");
  dirs.push(dir);
  const said: string[] = [];
  const trace = new SessionTrace(join(dir, "run"), (why) => said.push(why));
  trace.event("user", { text: "one" });
  // The folder is gone, as when a disk is taken out.
  rmSync(join(dir, "run"), { recursive: true });
  for (let i = 0; i < 3; i++) trace.event("user", { text: "lost" });
  expect(said).toHaveLength(1);
});

test("where keyser's own folder cannot be written, a session works out of the temp folder", () => {
  const home = tmp("keyser-trace-");
  dirs.push(home);
  process.env.KEYSER_HOME = home;
  expect(workFolder("traces", "now")).toBe(join(home, "traces", "now"));
  expect(existsSync(join(home, "traces", "now"))).toBe(true);
  writeFileSync(join(home, "snapshots"), "");
  expect(workFolder("snapshots", "here").startsWith(tmpdir())).toBe(true);
  expect(readFileSync(join(home, "snapshots"), "utf8")).toBe("");
});
