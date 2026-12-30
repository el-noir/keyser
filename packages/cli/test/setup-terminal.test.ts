// First-run setup in a real terminal: the arrow-key list hands over to the hidden key prompt.
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ahArgv, childEnv, tmp } from "../../core/test/helpers.ts";

// Bun opens a pseudo-terminal on Linux and macOS only.
test.skipIf(process.platform === "win32")("setup keeps running after a provider is picked, and asks again for an empty key", async () => {
  const home = tmp();
  writeFileSync(join(home, "providers.json"), JSON.stringify({ mylab: { wire: "openai", baseUrl: "http://127.0.0.1:9/v1", keyEnv: "MYLAB_KEY" } }));
  let out = "";
  const options = {
    cwd: home,
    env: childEnv(home, { KEYSER_HOME: home, TERM: "xterm-256color" }),
    terminal: { cols: 100, rows: 40, data: (_terminal: unknown, chunk: Uint8Array) => { out += Buffer.from(chunk).toString(); } },
  };
  const proc = Bun.spawn([...ahArgv(join(import.meta.dir, "..", "bin")), "setup"], options as never) as unknown as { terminal: { write(s: string): void }; exitCode: number | null; kill(): void };
  const seen = async (text: string) => {
    for (let i = 0; i < 150 && !out.includes(text) && proc.exitCode === null; i++) await Bun.sleep(100);
    return out.includes(text);
  };
  try {
    expect(await seen("Which AI provider")).toBe(true);
    await Bun.sleep(300);
    proc.terminal.write("mylab");
    await Bun.sleep(300);
    proc.terminal.write("\r");
    expect(await seen("Paste the API key for mylab")).toBe(true);
    await Bun.sleep(500);
    expect(proc.exitCode).toBeNull();
    proc.terminal.write("\r");
    expect(await seen("No key arrived")).toBe(true);
    proc.terminal.write("sk-test-123\r");
    expect(await seen("Saved the key for mylab")).toBe(true);
    expect(JSON.parse(readFileSync(join(home, "auth.json"), "utf8"))).toMatchObject({ mylab: "sk-test-123" });
    // The provider cannot list models here, so setup goes on to ask for a name: still running, still listening.
    expect(await seen("Model name:")).toBe(true);
  } finally {
    proc.kill();
  }
}, 40_000);
