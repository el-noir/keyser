import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveName } from "../src/commands/update.ts";
import { inPathList } from "../src/update/place.ts";
import { checksOff, later, updateNotice, updateState } from "../src/update/release.ts";

let home: string;
let asked = 0;
let server: ReturnType<typeof Bun.serve>;
let env: Record<string, string>;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "keyser-release-test-"));
  asked = 0;
  server = Bun.serve({ port: 0, fetch: () => (asked++, Response.json({ tag_name: "v1.4.0" })) });
  env = { KEYSER_HOME: home, KEYSER_UPDATE_URL: `http://127.0.0.1:${server.port}/latest` };
});
afterEach(() => {
  server.stop(true);
  rmSync(home, { recursive: true, force: true });
});

test("versions are compared by their numbers", () => {
  expect(later("0.10.0", "0.9.9")).toBe(true);
  expect(later("v1.0.0", "1.0.0")).toBe(false);
  expect(later("0.6.0", "0.6.1")).toBe(false);
});

test("a newer release is asked about once a day, and the terminal's note comes from what is already known", async () => {
  expect(updateNotice("1.0.0", { ...env, KEYSER_NO_UPDATE_CHECK: "1" })).toBeUndefined();
  expect(await updateState("1.0.0", { env })).toMatchObject({ latest: "1.4.0", newer: true });
  expect(await updateState("1.4.0", { env })).toMatchObject({ newer: false });
  expect(asked).toBe(1);
  expect(updateNotice("1.0.0", env)).toContain("Keyser 1.4.0 is out");
  expect(updateNotice("1.4.0", env)).toBeUndefined();
  await updateState("1.0.0", { env, fresh: true });
  expect(asked).toBe(2);
});

test("nothing is asked on its own in private mode, in CI, or when the person said no", async () => {
  writeFileSync(join(home, "config.json"), JSON.stringify({ private: "on" }));
  expect(checksOff(env, home)).toBe("private mode is on");
  expect(await updateState("1.0.0", { env })).toMatchObject({ newer: false, off: "private mode is on" });
  expect(asked).toBe(0);
  expect(checksOff({ ...env, CI: "true" }, home)).toContain("CI");
  expect(readFileSync(join(home, "config.json"), "utf8")).toContain("private");
});

test("release files and PATH folders are named as the installers name them", () => {
  expect(archiveName("win32", "x64", false)).toBe("keyser-windows-x64.zip");
  expect(archiveName("linux", "arm64", true)).toBe("keyser-linux-arm64-musl.tar.gz");
  expect(archiveName("darwin", "arm64", false)).toBe("keyser-darwin-arm64.tar.gz");
  expect(inPathList("/usr/bin:/home/a/.local/bin/", "/home/a/.local/bin", ":")).toBe(true);
  expect(inPathList("/usr/bin", "/home/a/.local/bin", ":")).toBe(false);
});
