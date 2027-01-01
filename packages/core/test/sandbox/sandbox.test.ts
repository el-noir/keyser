import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { canWrite, createSandbox, describeSandbox, detectBackend, wrapCommand } from "../../src/sandbox/sandbox.ts";
import { executeCalls, toolsFor } from "../../src/tools/index.ts";
import { defaultShell, resetShell } from "../../src/sandbox/shell.ts";
import { exec } from "../../src/tools/bash.ts";
import { profile, removeDir, SANDBOX_DIR, tmp } from "../helpers.ts";

const backend = detectBackend();

function setup(opts: { backend?: "bwrap" | "seatbelt" | "none"; allowNet?: boolean } = {}) {
  const cwd = join(tmp(), "work");
  mkdirSync(cwd);
  // An "outside" directory that is not under any temp root.
  const outside = join(homedir(), `.keyser-sandbox-test-${process.pid}-${Math.random().toString(36).slice(2)}`);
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
    expect(cwd).toMatch(/[\\/]work$/);
  });

  test("--sandbox on fails clearly when nothing can enforce it", () => {
    expect(() => createSandbox({ mode: "on", cwd: "/tmp", backend: "none" })).toThrow("needs a command sandbox");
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

// Runs on Windows only, where the helper is built with the compiler that ships with the system.
describe.skipIf(process.platform !== "win32")("commands under the Windows write-restricted token", () => {
  // "on" switches this process to PowerShell; the tests after these must find the machine's own shell again.
  afterEach(() => resetShell());
  const open = (mode: "auto" | "on" = "on") => {
    resetShell();
    process.env.KEYSER_SANDBOX_DIR = SANDBOX_DIR;
    const cwd = join(tmp(), "work");
    mkdirSync(cwd);
    const outside = join(homedir(), `.keyser-sandbox-test-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(outside);
    writeFileSync(join(outside, "readable.txt"), "can be read\n");
    const before = defaultShell().kind;
    const sandbox = createSandbox({ mode, cwd });
    const call = async (command: string, timeoutMs = 60_000) => {
      const r = await exec(command, { cwd, timeoutMs, cap: 20_000, sandbox });
      return { output: r.output.trim(), code: r.exitCode, timedOut: r.timedOut };
    };
    return { cwd, outside, sandbox, call, before };
  };

  test("with Git Bash, auto leaves commands as they were and says how to get the sandbox; on switches to PowerShell", () => {
    const auto = open("auto");
    removeDir(auto.outside);
    if (auto.before === "bash") {
      expect(auto.sandbox.backend).toBe("none");
      expect(auto.sandbox.why).toContain("keyser config set sandbox on");
    }
    const on = open("on");
    removeDir(on.outside);
    // The reason is part of the failure, so a broken setup on a machine nobody can reach explains itself.
    expect({ backend: on.sandbox.backend, why: on.sandbox.why }).toEqual({ backend: "restricted", why: undefined });
    expect(defaultShell().kind).toBe("powershell");
    expect(describeSandbox(on.sandbox)).toContain("access denied");
    // The first one to need the sandbox builds it, which takes a slow machine longer than a test usually gets.
  }, 60_000);

  test("a command writes in the working folder and its temp folder, reads elsewhere, and cannot write elsewhere", async () => {
    const { cwd, outside, call } = open();
    try {
      const inside = await call("'data' | Set-Content inside.txt; Get-Content inside.txt | Sort-Object; New-Item -ItemType Directory sub | Out-Null; 'more' | Set-Content sub/deep.txt; cmd /c \"echo from-cmd\"; 'done'");
      expect(inside.output).toContain("data");
      expect(inside.output).toContain("from-cmd");
      expect(inside.output).toContain("done");
      expect(inside.code).toBe(0);
      expect(readFileSync(join(cwd, "inside.txt"), "utf8").trim()).toBe("data");
      expect(readFileSync(join(cwd, "sub", "deep.txt"), "utf8").trim()).toBe("more");

      const ps = (path: string) => path.replaceAll("'", "''");
      const read = await call(`Get-Content '${ps(join(outside, "readable.txt"))}'`);
      expect(read.output).toContain("can be read");

      const blocked = await call(`'x' | Set-Content '${ps(join(outside, "out.txt"))}'`);
      expect(blocked.code).not.toBe(0);
      expect(existsSync(join(outside, "out.txt"))).toBe(false);
      const overwrite = await call(`'changed' | Set-Content '${ps(join(outside, "readable.txt"))}'`);
      expect(overwrite.code).not.toBe(0);
      expect(readFileSync(join(outside, "readable.txt"), "utf8")).toBe("can be read\n");
      const removal = await call(`Remove-Item '${ps(join(outside, "readable.txt"))}'`);
      // What matters is that the file is still there; the output is in the comparison so a failure shows what happened.
      expect({ kept: existsSync(join(outside, "readable.txt")), code: removal.code === 0 ? 0 : "failed", output: removal.output.slice(0, 300) }).toMatchObject({ kept: true, code: "failed" });
      const moved = await call(`Move-Item '${ps(join(outside, "readable.txt"))}' '${ps(join(outside, "moved.txt"))}'`);
      expect({ kept: existsSync(join(outside, "readable.txt")), output: moved.output.slice(0, 300) }).toMatchObject({ kept: true });

      const temp = await call("'t' | Set-Content (Join-Path $env:TEMP 'keyser-probe.txt'); Get-Content (Join-Path $env:TEMP 'keyser-probe.txt'); $env:HTTPS_PROXY");
      expect(temp.output).toContain("t");
      expect(temp.output).toContain("127.0.0.1:9");
      expect(temp.code).toBe(0);

      expect((await call("exit 7")).code).toBe(7);
    } finally {
      removeDir(outside);
    }
  }, 120_000);

  test("a command that runs too long is still stopped", async () => {
    const { outside, call } = open();
    removeDir(outside);
    const started = Date.now();
    const r = await call("Start-Sleep 30", 2000);
    expect(r.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 60_000);
});
