import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { canWrite, createSandbox, describeSandbox, detectBackend, wrapCommand } from "../src/sandbox.ts";
import { executeCalls, toolsFor } from "../src/tools/index.ts";
import { profile, tmp } from "./helpers.ts";

const backend = detectBackend();

function setup(opts: { backend?: "bwrap" | "seatbelt" | "none"; allowNet?: boolean } = {}) {
  const cwd = join(tmp(), "work");
  mkdirSync(cwd);
  // An "outside" directory that is not under any temp root.
  const outside = join(homedir(), `.ah-sandbox-test-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const sandbox = createSandbox({ mode: "auto", cwd, backend: opts.backend ?? "none", allowNet: opts.allowNet });
  // Temp is writable by design, so the test narrows the roots to the working directory alone.
  sandbox.writable = sandbox.writable.filter((r) => /[\\/]work$/.test(r));
  const p = profile();
  const call = async (name: string, input: Record<string, unknown>) =>
    (await executeCalls([{ id: "1", name, input }], toolsFor(p), { cwd, profile: p, spillDir: join(cwd, ".spill"), sandbox }))[0]!;
  return { cwd, outside, sandbox, call };
}

describe("write rule in the file tools", () => {
  test("writes inside the working directory pass; outside, through .., or through a symlink are refused", async () => {
    const { cwd, outside, call } = setup();
    mkdirSync(outside);
    try {
      writeFileSync(join(outside, "victim.txt"), "original\n");
      symlinkSync(outside, join(cwd, "link"));
      expect((await call("write", { path: "new/deep/a.txt", content: "x" })).isError).toBe(false);
      for (const path of [join(outside, "b.txt"), "../escape.txt", "link/c.txt"]) {
        const r = await call("write", { path, content: "x" });
        expect(r.isError).toBe(true);
        expect(r.output).toContain("outside the sandbox");
      }
      const edit = await call("edit", { path: "link/victim.txt", old: "original", new: "changed" });
      expect(edit.output).toContain("outside the sandbox");
      expect(readFileSync(join(outside, "victim.txt"), "utf8")).toBe("original\n");
      expect(existsSync(join(outside, "b.txt")) || existsSync(join(outside, "c.txt"))).toBe(false);
      // Reading outside is allowed: only writes are limited.
      expect((await call("read", { path: join(outside, "victim.txt") })).output).toBe("original");
    } finally {
      await Bun.$`rm -rf ${outside}`.quiet();
    }
  });

  test("sandbox off allows any path the user could write", () => {
    const off = createSandbox({ mode: "off", cwd: "/" });
    expect(off.enabled).toBe(false);
    expect(canWrite(off, "/etc/anything")).toBe(true);
    expect(describeSandbox(off)).toBe("");
  });
});

describe("command wrapping", () => {
  test("builds the bubblewrap and seatbelt command lines", () => {
    const { sandbox, cwd } = setup({ backend: "bwrap" });
    const argv = wrapCommand(sandbox, "echo hi");
    expect(argv.slice(0, 4)).toEqual(["bwrap", "--ro-bind", "/", "/"]);
    expect(argv).toContain("--unshare-net");
    expect(argv.join(" ")).toContain(`--bind ${sandbox.writable[0]} ${sandbox.writable[0]}`);
    expect(argv.slice(-3)).toEqual(["bash", "-c", "echo hi"]);
    expect(wrapCommand({ ...sandbox, allowNet: true }, "x")).not.toContain("--unshare-net");
    expect(describeSandbox(sandbox)).toContain("no network access");

    const mac = wrapCommand({ ...sandbox, backend: "seatbelt" }, "echo hi");
    expect(mac[0]).toBe("sandbox-exec");
    expect(mac[2]).toContain("(deny file-write*)");
    expect(mac[2]).toContain(`(subpath "${sandbox.writable[0]!.replaceAll("\\", "\\\\")}")`);
    expect(mac[2]).toContain("(deny network*)");
    expect(cwd.endsWith("/work")).toBe(true);
  });

  test("--sandbox on fails clearly when nothing can enforce it", () => {
    expect(() => createSandbox({ mode: "on", cwd: "/tmp", backend: "none" })).toThrow("needs bubblewrap");
    expect(createSandbox({ mode: "auto", cwd: "/tmp", backend: "none" })).toMatchObject({ enabled: true, backend: "none" });
  });
});

// Runs only where bubblewrap actually works. Inside most containers and CI runners it does not.
describe.skipIf(backend !== "bwrap")("commands under bubblewrap", () => {
  test("can write in the working directory, cannot write outside it, and have no network", async () => {
    const { cwd, outside, call } = setup({ backend: "bwrap" });
    mkdirSync(outside);
    try {
      const ok = await call("bash", { command: "echo data > inside.txt && cat inside.txt && cat /etc/hostname > /dev/null && echo read-ok" });
      expect(ok.output).toBe("data\nread-ok");
      expect(readFileSync(join(cwd, "inside.txt"), "utf8")).toBe("data\n");

      const blocked = await call("bash", { command: `echo x > ${outside}/out.txt` });
      expect(blocked.isError).toBe(true);
      expect(blocked.output).toContain("Read-only file system");
      expect(existsSync(join(outside, "out.txt"))).toBe(false);

      // /proc is mounted fresh inside the sandbox, so it shows the sandbox's own network: loopback only.
      const net = await call("bash", { command: "tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' '" });
      expect(net.output).toBe("lo");
    } finally {
      await Bun.$`rm -rf ${outside}`.quiet();
    }
  });

  test("timeouts still kill everything, and --allow-net keeps the host network", async () => {
    const { call } = setup({ backend: "bwrap" });
    const started = Date.now();
    const r = await call("bash", { command: "sleep 30", timeout_sec: 1 });
    expect(r.output).toContain("Timed out after 1s");
    expect(Date.now() - started).toBeLessThan(5000);
    const open = setup({ backend: "bwrap", allowNet: true });
    expect((await open.call("bash", { command: "tail -n +3 /proc/net/dev | wc -l" })).output).not.toBe("1");
  });
});
