// Private mode, through the real program. The stand-in model runs on this machine, which is what private mode wants.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { desk } from "../support/keyser.ts";
import { task } from "../support/standin.ts";

let d: ReturnType<typeof desk>;
afterEach(() => d?.close());

const tools = () => ((d.model.requests.at(-1) as unknown as { tools?: { function: { name: string } }[] }).tools ?? []).map((t) => t.function.name);
const UNHELD = "Private mode cannot be kept here with nobody watching";

test("a private run uses a model on this machine, offers no way out, and says where every request went", async () => {
  d = desk();
  expect((await d.keyser(["setup"], "\n2\n")).code).toBe(0);
  const usual = await d.keyser(["-p", task("Hello", ["Hi."])]);
  expect(usual.stderr).not.toContain("Private:");
  expect(tools()).toContain("web_fetch");

  const before = d.model.requests.length;
  const run = await d.keyser(["--private", "-p", task("Make a greeting", [{ name: "write", input: { path: "hello.js", content: "console.log('hi');\n" } }, { name: "bash", input: { command: "node hello.js" } }, "Done."])]);
  if (run.stderr.includes(UNHELD)) {
    // No sandbox here keeps commands off the network, and nobody is watching: the run must not start at all.
    expect(run.code).not.toBe(0);
    expect(d.model.requests.length).toBe(before);
    expect(run.stderr).toContain("Open the full session (keyser --private)");
    return;
  }
  expect(run.code).toBe(0);
  const port = new URL(d.model.url).port;
  expect(run.stderr).toMatch(new RegExp(`Private: \\d+ requests made, all to this machine \\((127\\.0\\.0\\.1|localhost):${port} \\(\\d+\\)\\)\\. Nothing was sent anywhere else\\.`));
  for (const gone of ["web_search", "web_fetch", "browser", "tool_search", "tool_call"]) expect(tools()).not.toContain(gone);
  expect(tools()).toContain("bash");
  expect(readFileSync(join(d.project, "hello.js"), "utf8")).toContain("hi");

  // One forgotten flag must not send the whole conversation out.
  const on = await d.keyser(["-c", "-p", task("And now?", ["Still here."])]);
  expect(on.stderr).toContain("carried on in private mode");
  expect(on.stderr).toContain("Nothing was sent anywhere else.");
  expect(tools()).not.toContain("web_fetch");
}, 60_000);

test("a model somewhere else is refused before anything is sent, and the switches cannot contradict each other", async () => {
  d = desk();
  expect((await d.keyser(["setup"], "\n2\n")).code).toBe(0);
  const providers = JSON.parse(readFileSync(join(d.home, "providers.json"), "utf8"));
  writeFileSync(join(d.home, "providers.json"), JSON.stringify({ ...providers, far: { wire: "openai", baseUrl: "https://models.example.com/v1" } }));
  const before = d.model.requests.length;

  const far = await d.keyser(["--private", "--model", "far/big", "-p", "hello"], undefined, { OPENAI_API_KEY: "test-key" });
  expect(far.code).not.toBe(0);
  expect(far.stderr).toContain("Private mode needs a model that runs on this machine, and far/big is at models.example.com.");
  const moved = await d.keyser(["--private", "--base-url", "https://elsewhere.example.com/v1", "-p", "hello"]);
  expect(moved.stderr).toContain("is at elsewhere.example.com");
  expect((await d.keyser(["--private", "--allow-net", "-p", "hello"])).stderr).toContain("Use one or the other.");

  // Kept as a setting, a project may ask for it and may not lift it.
  expect((await d.keyser(["config", "set", "private", "on"])).code).toBe(0);
  mkdirSync(join(d.project, ".keyser"));
  writeFileSync(join(d.project, ".keyser", "config.json"), JSON.stringify({ private: "off" }));
  expect((await d.keyser(["--model", "far/big", "-p", "hello"], undefined, { OPENAI_API_KEY: "test-key" })).stderr).toContain("Private mode needs a model that runs on this machine");
  expect(d.model.requests.length).toBe(before);
}, 60_000);
