#!/usr/bin/env bun
// Command line entry point. `ah run` is headless and never reads stdin; `ah chat` is a small interactive session.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Agent } from "./agent.ts";
import { accessToken, loadSession, login, logout, planUsageGranted } from "./auth/chatgpt.ts";
import { loadBuiltinProfiles, parseProfile } from "./profile.ts";
import { buildSystemPrompt, projectInstructions } from "./prompt.ts";
import { createProvider } from "./providers/index.ts";
import { loadProviders, resolveCredentials, resolveModel, saveKey } from "./providers/registry.ts";
import { toolsFor } from "./tools/index.ts";
import { createSandbox, describeSandbox, type SandboxMode } from "./sandbox.ts";
import { FileTrace, summarize } from "./trace.ts";
import { zeroUsage } from "./types.ts";

const USAGE = `Usage:
  ah run  --model <provider>/<model> (--prompt-file <path> | --prompt <text>) [options]
  ah chat --model <provider>/<model> [options]
  ah login <provider>         Save an API key (read from stdin), or sign in with ChatGPT (ah login chatgpt)
  ah logout <provider>        Remove a saved key
  ah providers                List providers and whether each has a key

Options:
  --model <provider>/<model>  See \`ah providers\` for the provider names
  --prompt-file <path>        File holding the task
  --prompt, -p <text>         The task as text
  --trace-dir <dir>           Where summary.json and events.jsonl go (default ~/.agent-harness/traces/<time>)
  --max-turns <n>             Most model calls (default 200)
  --max-cost <usd>            Stop when the known cost reaches this
  --cwd <dir>                 Working directory (default: current)
  --profile <file>            Use this model profile instead of a built-in one
  --base-url <url>            Override the provider's API address
  --sandbox <auto|on|off>     auto (default): sandbox commands where the system can; on: refuse to run without it
  --allow-net                 Let sandboxed commands use the network
  --allow-write <dir>         Also let the agent write here (repeatable)
  --quiet                     Print only the final reply
`;

class UsageError extends Error {}

async function accounts(command: "providers" | "login" | "logout", name: string | undefined): Promise<number> {
  const providers = loadProviders();
  if (command === "providers") {
    for (const [id, entry] of Object.entries(providers)) {
      const c = resolveCredentials(id, entry);
      const session = entry.auth ? loadSession() : undefined;
      const key = session ? (session.tokens ? `signed in${session.tokens.email ? ` as ${session.tokens.email}` : ""}${planUsageGranted(session) ? "" : ", plan usage not approved"}` : "not signed in (ah login chatgpt)")
        : c.source === "environment" ? `key from ${entry.keyEnv}` : c.source === "saved" ? "key saved by ah login" : c.source === "not needed" ? "no key needed" : `no key (${entry.keyEnv})`;
      process.stdout.write(`${id.padEnd(12)} ${entry.wire.padEnd(10)} ${key}\n`);
    }
    return 0;
  }
  if (!name || !providers[name]) throw new UsageError(`Name a provider: ${Object.keys(providers).join(", ")}.`);
  if (providers[name].auth === "chatgpt") {
    if (command === "logout") {
      const confirmed = await logout();
      process.stderr.write(confirmed ? "Signed out of ChatGPT.\n" : "Local tokens were removed, but OpenAI did not confirm the sign-out. You can disconnect the app in ChatGPT Settings.\n");
      return 0;
    }
    const session = await login({
      open: (url) => {
        process.stderr.write(`Open this address in your browser to sign in with ChatGPT:\n\n${url}\n\nWaiting for the sign-in to finish...\n`);
        const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
        try {
          Bun.spawn([opener, url], { stdout: "ignore", stderr: "ignore" }).unref();
        } catch {
          // No browser opener here. The address above still works.
        }
      },
    });
    const who = session.tokens?.email ? ` as ${session.tokens.email}` : "";
    if (!planUsageGranted(session)) {
      process.stderr.write(`Signed in${who}, but plan usage was not approved, so model calls cannot be paid from the plan. Run the login again and allow it, or use an API key.\n`);
      return 1;
    }
    process.stderr.write(`Signed in${who}. Model calls with --model chatgpt/<model> are paid from this ChatGPT plan.\n`);
    return 0;
  }
  if (command === "logout") {
    saveKey(name, undefined);
    process.stderr.write(`Removed the saved key for ${name}.\n`);
    return 0;
  }
  if (!providers[name].keyEnv) throw new UsageError(`${name} needs no key.`);
  // The key comes from stdin, never from an argument, so it stays out of shell history and process lists.
  const tty = process.stdin.isTTY;
  if (tty) {
    process.stderr.write(`Paste the API key for ${name} and press Enter (input is hidden): `);
    process.stdin.setRawMode(true);
  }
  let key = "";
  for await (const chunk of process.stdin) {
    key += String(chunk);
    if (/[\r\n\u0003\u0004]/.test(key)) break;
  }
  if (tty) {
    process.stdin.setRawMode(false);
    process.stderr.write("\n");
  }
  process.stdin.pause();
  if (key.includes("\u0003")) return 130;
  key = key.replace(/[\r\n\u0004]/g, "").trim();
  if (!key) throw new UsageError("No key was given.");
  process.stderr.write(`Saved the key for ${name} in ${saveKey(name, key)}.\n`);
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const command = argv[0];
  // Help works after a command too (`ah run --help`); the rig reads it to see which flags this version has.
  if (!command || command === "help" || argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (command === "providers" || command === "login" || command === "logout") return accounts(command, argv[1]);
  if (command !== "run" && command !== "chat") throw new UsageError(`Unknown command "${command}".`);
  const { values } = parseArgs({
    args: argv.slice(1),
    options: {
      model: { type: "string" },
      "prompt-file": { type: "string" },
      prompt: { type: "string", short: "p" },
      "trace-dir": { type: "string" },
      "max-turns": { type: "string" },
      "max-cost": { type: "string" },
      cwd: { type: "string" },
      profile: { type: "string" },
      "base-url": { type: "string" },
      sandbox: { type: "string", default: "auto" },
      "allow-net": { type: "boolean", default: false },
      "allow-write": { type: "string", multiple: true },
      quiet: { type: "boolean", default: false },
    },
  });
  if (!values.model) throw new UsageError("--model is required.");
  const cwd = resolve(values.cwd ?? process.cwd());
  const traceDir = resolve(values["trace-dir"] ?? join(homedir(), ".agent-harness", "traces", new Date().toISOString().replace(/[:.]/g, "-")));
  const trace = new FileTrace(traceDir);
  const startedAt = Date.now();

  // From here on a failure is the harness's own, and the trace directory must still say so.
  try {
    const override = values.profile ? parseProfile(readFileSync(values.profile, "utf8"), values.profile) : undefined;
    const target = resolveModel(values.model, loadBuiltinProfiles(), loadProviders(), override);
    const numberFlag = (name: "max-turns" | "max-cost") => {
      if (values[name] === undefined) return undefined;
      const n = Number(values[name]);
      if (!Number.isFinite(n) || n <= 0) throw new UsageError(`--${name} must be a positive number.`);
      return n;
    };
    const creds = resolveCredentials(target.provider, target.entry, process.env, values["base-url"]);
    // The Anthropic SDK has its own credential sources beyond the key, and a custom address may need no key at all.
    if (creds.source === "missing" && target.entry.wire !== "anthropic" && !values["base-url"] && !(target.entry.baseUrlEnv && process.env[target.entry.baseUrlEnv])) {
      throw new Error(`${target.entry.keyEnv} is not set. Set it, or run: ah login ${target.provider}`);
    }
    // Fails now, before any work, if the account is not signed in.
    if (creds.source === "sign-in") await accessToken();
    const provider = createProvider(target.model, target.profile, {
      baseUrl: creds.baseUrl,
      apiKey: creds.apiKey,
      ...(creds.source === "sign-in" ? { token: () => accessToken() } : {}),
    });

    const abort = new AbortController();
    let interrupts = 0;
    process.on("SIGINT", () => {
      if (++interrupts > 1) process.exit(130);
      abort.abort(new Error("interrupted"));
    });
    process.on("SIGTERM", () => abort.abort(new Error("terminated")));

    const quiet = values.quiet;
    const err = (s: string) => { if (!quiet) process.stderr.write(s); };
    if (!["auto", "on", "off"].includes(values.sandbox)) throw new UsageError("--sandbox must be auto, on or off.");
    const sandbox = createSandbox({
      mode: values.sandbox as SandboxMode,
      cwd,
      allowNet: values["allow-net"],
      extraWritable: [traceDir, ...(values["allow-write"] ?? []).map((d) => resolve(d))],
    });
    if (sandbox.enabled && sandbox.backend === "none") err("ah: no command sandbox works on this system (bubblewrap or sandbox-exec). File writes are still limited to the working directory; commands are not.\n");
    let midLine = false;
    const agent = new Agent({
      provider,
      profile: target.profile,
      model: values.model,
      system: buildSystemPrompt(target.profile, cwd, describeSandbox(sandbox)),
      tools: toolsFor(target.profile),
      cwd,
      spillDir: join(traceDir, "outputs"),
      sandbox: sandbox.enabled ? sandbox : undefined,
      trace,
      maxTurns: numberFlag("max-turns"),
      maxCostUsd: numberFlag("max-cost"),
      signal: abort.signal,
      onText: (delta) => { err(delta); midLine = !delta.endsWith("\n"); },
      onToolCall: (name, input) => {
        const brief = JSON.stringify(input);
        err(`${midLine ? "\n" : ""}> ${name} ${brief.length > 160 ? brief.slice(0, 160) + "…" : brief}\n`);
        midLine = false;
      },
      onToolResult: (r) => { if (r.isError) err(`  ! ${r.output.split("\n")[0]?.slice(0, 160)}\n`); },
    });

    const withInstructions = (task: string) => {
      const instructions = projectInstructions(cwd);
      return instructions ? `${instructions}\n\n${task}` : task;
    };

    if (command === "run") {
      const task = values["prompt-file"] ? readFileSync(values["prompt-file"], "utf8") : values.prompt;
      if (!task?.trim()) throw new UsageError("Give the task with --prompt-file or --prompt.");
      const result = await agent.run(withInstructions(task));
      if (midLine) err("\n");
      if (result.error) process.stderr.write(`ah: ${result.status}: ${result.error}\n`);
      const s = result.summary;
      err(`[${s.stop}] ${s.turns} turns, ${s.input_tokens} in / ${s.output_tokens} out, ${s.cost_usd === null ? "cost unknown" : `$${s.cost_usd.toFixed(4)}`}, ${(s.duration_ms / 1000).toFixed(1)}s. Trace: ${traceDir}\n`);
      // The streamed reply went to stderr; stdout carries only the final reply, for scripts.
      if (result.text) process.stdout.write(result.text.trimEnd() + "\n");
      // Exit 0 whenever the agent stopped on its own. Non-zero means the harness failed.
      return result.status === "error" ? 1 : result.status === "aborted" ? 130 : 0;
    }

    // Lines are read straight from stdin, so piped input works the same as a terminal.
    const lines = (async function* () {
      let buffer = "";
      for await (const chunk of process.stdin) {
        buffer += String(chunk);
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          yield buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
        }
      }
      if (buffer) yield buffer;
    })();
    let first = true;
    process.stderr.write("\n› ");
    for await (const raw of lines) {
      const line = raw.trim();
      if (line === "/exit" || line === "/quit") break;
      if (line) {
        const result = await agent.run(first ? withInstructions(line) : line);
        first = false;
        if (midLine) err("\n");
        midLine = false;
        if (quiet && result.text) process.stdout.write(result.text.trimEnd() + "\n");
        if (result.error) process.stderr.write(`ah: ${result.status}: ${result.error}\n`);
        if (result.status === "aborted") break;
      }
      process.stderr.write("\n› ");
    }
    return 0;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    trace.event("end", { status: "error", error: message });
    trace.summary(summarize(values.model, "error", 0, zeroUsage(), undefined, Date.now() - startedAt, message));
    throw e;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`ah: ${e instanceof Error ? e.message : String(e)}\n`);
      if (e instanceof UsageError || (e as { code?: string })?.code?.startsWith("ERR_PARSE_ARGS")) process.stderr.write("\n" + USAGE);
      process.exit(2);
    },
  );
}
