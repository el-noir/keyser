// `keyser update` and the command the desktop app installs, with the real one-file program and a stand-in release.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveName } from "../../packages/cli/src/commands/update.ts";

const SLOW = 120_000;
const WINDOWS = process.platform === "win32";
const NAME = WINDOWS ? "keyser.exe" : "keyser";
const root = join(import.meta.dir, "..", "..");
let dir: string;
let built: string;
let release: ReturnType<typeof Bun.serve>;
let latest = "99.0.0";
let sums = "";

/** Not spawnSync: the stand-in release is served by this same process, which must stay free to answer. */
const run = async (program: string, args: string[], env: Record<string, string> = {}) => {
  const home = join(dir, "home");
  const proc = Bun.spawn([program, ...args], { stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "", HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, "local"), KEYSER_HOME: join(home, ".keyser"), KEYSER_UPDATE_URL: `http://127.0.0.1:${release.port}/latest`, KEYSER_RELEASE_URL: `http://127.0.0.1:${release.port}/files`, KEYSER_NO_PATH: "1", ...env } });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out, err };
};
/** A copy of the program to work on, so the built one stays as it is. */
const copy = (name: string) => {
  mkdirSync(join(dir, name), { recursive: true });
  const program = join(dir, name, NAME);
  copyFileSync(built, program);
  return program;
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "keyser-update-test-"));
  mkdirSync(join(dir, "build"));
  built = join(dir, "build", NAME);
  const made = Bun.spawnSync(["bun", "build", "--compile", join(root, "packages/cli/src/main.ts"), "--outfile", built], { cwd: root });
  if (made.exitCode !== 0) throw new Error(made.stderr.toString());
  // The release holds the same program under this system's archive name, which is enough to see it put in place.
  const archive = archiveName();
  const packed = Bun.spawnSync(WINDOWS ? ["tar", "-a", "-cf", join(dir, archive), NAME] : ["tar", "-czf", join(dir, archive), NAME], { cwd: join(dir, "build") });
  if (packed.exitCode !== 0) throw new Error(packed.stderr.toString());
  sums = `${createHash("sha256").update(readFileSync(join(dir, archive))).digest("hex")}  ${archive}\n`;
  release = Bun.serve({ port: 0, fetch: (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/latest") return Response.json({ tag_name: `v${latest}` });
    if (path === "/files/SHA256SUMS") return new Response(sums);
    if (path === `/files/${archive}`) return new Response(readFileSync(join(dir, archive)));
    return new Response("no", { status: 404 });
  } });
}, SLOW);
afterAll(() => {
  release?.stop(true);
  // Windows lets go of a program a moment after it has ended, and a temporary folder left behind breaks nothing.
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch {}
});

test("the app's command is put where a terminal finds it, and taking it away removes only what was put", async () => {
  const program = copy("app");
  const bin = join(dir, "bin-new");
  const env = { KEYSER_INSTALL_DIR: bin };
  const put = JSON.parse((await run(program, ["app-command", "install"], env)).out);
  expect(put).toMatchObject({ path: join(bin, NAME), installed: true });
  expect(put.version).toMatch(/^\d+\.\d+\.\d+/);
  expect(JSON.parse((await run(program, ["app-command", "remove"], env)).out).installed).toBe(false);

  // A keyser that was already there, the same version, is left alone and is still there afterwards.
  const theirs = join(dir, "bin-theirs");
  mkdirSync(theirs);
  copyFileSync(built, join(theirs, NAME));
  await run(program, ["app-command", "install"], { KEYSER_INSTALL_DIR: theirs });
  await run(program, ["app-command", "remove"], { KEYSER_INSTALL_DIR: theirs });
  expect(existsSync(join(theirs, NAME))).toBe(true);
}, SLOW);

test("keyser update says when there is nothing newer, and --check changes nothing", async () => {
  const program = copy("check");
  const before = readFileSync(program);
  latest = "0.0.1";
  expect((await run(program, ["update"])).out).toContain("is the newest version");
  latest = "99.0.0";
  const check = await run(program, ["update", "--check"]);
  expect(check.out).toContain("Keyser 99.0.0 is out");
  expect(readFileSync(program).equals(before)).toBe(true);
}, SLOW);

test("keyser update puts the new program in place, and refuses a download that does not match its checksum", async () => {
  const program = copy("replace");
  // Something else stands where the program was, so a real replacement can be told from none.
  const good = sums;
  sums = `${"0".repeat(64)}  ${archiveName()}\n`;
  const refused = await run(program, ["update"]);
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("does not match its checksum");
  sums = good;
  const done = await run(program, ["update"]);
  expect(done.err).toBe("");
  expect(done.out).toContain("Keyser is now");
  expect(readFileSync(program).equals(readFileSync(built))).toBe(true);
  expect((await run(program, ["--version"])).out).toContain("keyser ");
}, SLOW);
