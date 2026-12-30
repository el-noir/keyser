import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { canWrite, createSandbox, describeSandbox, detectBackend, wrapCommand } from "../src/sandbox.ts";
import { executeCalls, toolsFor } from "../src/tools/index.ts";
import { detectShell } from "../src/shell.ts";
import { profile, removeDir, SANDBOX_DIR, tmp } from "./helpers.ts";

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
  const open = () => {
    process.env.KEYSER_SANDBOX_DIR = SANDBOX_DIR;
    const cwd = join(tmp(), "work");
    mkdirSync(cwd);
    const outside = join(homedir(), `.keyser-sandbox-test-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(outside);
    writeFileSync(join(outside, "readable.txt"), "can be read\n");
    const sandbox = createSandbox({ mode: "auto", cwd });
    const p = profile();
    const call = async (command: string, shell?: "powershell") => {
      if (!shell) return (await executeCalls([{ id: "1", name: "bash", input: { command } }], toolsFor(p), { cwd, profile: p, spillDir: join(cwd, ".spill"), sandbox }))[0]!;
      const { exec } = await import("../src/tools/bash.ts");
      const r = await exec(command, { cwd, timeoutMs: 60_000, cap: 20_000, sandbox, shell: detectShell("win32", { ...process.env, KEYSER_SHELL: "powershell" }) });
      return { output: r.output.trim(), isError: r.exitCode !== 0 };
    };
    return { cwd, outside, sandbox, call };
  };

  test("the sandbox sets itself up, and says why when it cannot", () => {
    const { sandbox, outside } = open();
    removeDir(outside);
    // The reason is part of the failure, so a broken setup on a machine nobody can reach explains itself.
    expect({ backend: sandbox.backend, why: sandbox.why }).toEqual({ backend: "restricted", why: undefined });
    expect(describeSandbox(sandbox)).toContain("access denied");
  });

  test("a command writes in the working folder and its temp folder, reads elsewhere, and cannot write elsewhere", async () => {
    const { cwd, outside, call } = open();
    try {
      const bash = detectShell().kind === "bash";
      const inside = await call(bash ? "echo data > inside.txt && cat inside.txt | sort && mkdir sub && echo more > sub/deep.txt && echo done" : "'data' | Set-Content inside.txt; Get-Content inside.txt; 'done'");
      expect(inside.output).toContain("data");
      expect(inside.output).toContain("done");
      expect(inside.isError).toBeFalsy();
      expect(readFileSync(join(cwd, "inside.txt"), "utf8").trim()).toBe("data");

      const ps = (path: string) => path.replaceAll("'", "''");
      const read = await call(`Get-Content '${ps(join(outside, "readable.txt"))}'`, "powershell");
      expect(read.output).toContain("can be read");

      const blocked = await call(`'x' | Set-Content '${ps(join(outside, "out.txt"))}'`, "powershell");
      expect(blocked.isError).toBe(true);
      expect(existsSync(join(outside, "out.txt"))).toBe(false);
      const overwrite = await call(`'changed' | Set-Content '${ps(join(outside, "readable.txt"))}'`, "powershell");
      expect(overwrite.isError).toBe(true);
      expect(readFileSync(join(outside, "readable.txt"), "utf8")).toBe("can be read\n");

      const temp = await call("'t' | Set-Content (Join-Path $env:TEMP 'keyser-probe.txt'); Get-Content (Join-Path $env:TEMP 'keyser-probe.txt'); $env:HTTPS_PROXY", "powershell");
      expect(temp.output).toContain("t");
      expect(temp.output).toContain("127.0.0.1:9");
      expect(temp.isError).toBeFalsy();

      const code = await call("exit 7", "powershell");
      expect(code.isError).toBe(true);
    } finally {
      removeDir(outside);
    }
  }, 120_000);

  test("a command that runs too long is still stopped, with everything it started", async () => {
    const { cwd, outside, sandbox } = open();
    removeDir(outside);
    const p = profile();
    const started = Date.now();
    const r = (await executeCalls([{ id: "1", name: "bash", input: { command: detectShell().kind === "bash" ? "sleep 30" : "Start-Sleep 30", timeout_sec: 2 } }], toolsFor(p), { cwd, profile: p, spillDir: join(cwd, ".spill"), sandbox }))[0]!;
    expect(r.output).toContain("Timed out after 2s");
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 60_000);
});
