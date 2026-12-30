#!/usr/bin/env bun
// Command line entry point. `ah run` is headless and never reads stdin; `ah chat` is a small interactive session.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Agent } from "./agent.ts";
import { loadBuiltinProfiles, parseProfile, resolveProfile, type Profile } from "./profile.ts";
import { buildSystemPrompt, projectInstructions } from "./prompt.ts";
import { createProvider } from "./providers/index.ts";
import { toolsFor } from "./tools/index.ts";
import { FileTrace, summarize } from "./trace.ts";
import { zeroUsage, type Wire } from "./types.ts";

const USAGE = `Usage:
  ah run  --model <provider>/<model> (--prompt-file <path> | --prompt <text>) [options]
  ah chat --model <provider>/<model> [options]

Options:
  --model <provider>/<model>  Provider is one of: ${"anthropic, openai, openrouter, deepseek, gemini"}
  --prompt-file <path>        File holding the task
  --prompt, -p <text>         The task as text
  --trace-dir <dir>           Where summary.json and events.jsonl go (default ~/.agent-harness/traces/<time>)
  --max-turns <n>             Most model calls (default 200)
  --max-cost <usd>            Stop when the known cost reaches this
  --cwd <dir>                 Working directory (default: current)
  --profile <file>            Use this model profile instead of a built-in one
  --base-url <url>            Override the provider's API address
  --quiet                     Print only the final reply
`;

interface ProviderEntry {
  wire: Wire;
  baseUrl?: string;
  keyEnv?: string;
  baseUrlEnv?: string;
}

/** Providers the --model prefix can name. Each maps to one of the three wire formats. */
export const PROVIDERS: Record<string, ProviderEntry> = {
  anthropic: { wire: "anthropic" },
  openai: { wire: "openai", baseUrl: "https://api.openai.com/v1", keyEnv: "OPENAI_API_KEY", baseUrlEnv: "OPENAI_BASE_URL" },
  openrouter: { wire: "openai", baseUrl: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY" },
  deepseek: { wire: "openai", baseUrl: "https://api.deepseek.com/v1", keyEnv: "DEEPSEEK_API_KEY" },
  gemini: { wire: "google", keyEnv: "GEMINI_API_KEY", baseUrlEnv: "GEMINI_BASE_URL" },
  google: { wire: "google", keyEnv: "GEMINI_API_KEY", baseUrlEnv: "GEMINI_BASE_URL" },
};

export interface ModelTarget {
  provider: string;
  entry: ProviderEntry;
  /** The model id sent to the provider. */
  model: string;
  profile: Profile;
}

export function resolveModel(spec: string, profiles: Profile[], override?: Profile): ModelTarget {
  const slash = spec.indexOf("/");
  const provider = slash > 0 ? spec.slice(0, slash) : "";
  const entry = PROVIDERS[provider];
  if (!entry) throw new Error(`--model must be <provider>/<model>, with provider one of: ${Object.keys(PROVIDERS).join(", ")}. Got "${spec}".`);
  const model = spec.slice(slash + 1);
  // Profiles describe the model family, whichever provider serves it, so match on the last path segment.
  const family = model.split("/").pop() ?? model;
  const found = override ?? resolveProfile(family, profiles);
  if (!found) throw new Error(`No profile matches model "${model}".`);
  return { provider, entry, model, profile: { ...found, wire: entry.wire } };
}

class UsageError extends Error {}

async function main(argv: string[]): Promise<number> {
  const command = argv[0];
  if (!command || command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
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
    const target = resolveModel(values.model, loadBuiltinProfiles(), override);
    const numberFlag = (name: "max-turns" | "max-cost") => {
      if (values[name] === undefined) return undefined;
      const n = Number(values[name]);
      if (!Number.isFinite(n) || n <= 0) throw new UsageError(`--${name} must be a positive number.`);
      return n;
    };
    const env = process.env;
    const provider = createProvider(target.model, target.profile, {
      baseUrl: values["base-url"] ?? (target.entry.baseUrlEnv ? env[target.entry.baseUrlEnv] : undefined) ?? target.entry.baseUrl,
      apiKey: target.entry.keyEnv ? env[target.entry.keyEnv] : undefined,
    });
    if (target.entry.keyEnv && !env[target.entry.keyEnv] && !values["base-url"] && !(target.entry.baseUrlEnv && env[target.entry.baseUrlEnv])) {
      throw new Error(`${target.entry.keyEnv} is not set.`);
    }

    const abort = new AbortController();
    let interrupts = 0;
    process.on("SIGINT", () => {
      if (++interrupts > 1) process.exit(130);
      abort.abort(new Error("interrupted"));
    });
    process.on("SIGTERM", () => abort.abort(new Error("terminated")));

    const quiet = values.quiet;
    const err = (s: string) => { if (!quiet) process.stderr.write(s); };
    let midLine = false;
    const agent = new Agent({
      provider,
      profile: target.profile,
      model: values.model,
      system: buildSystemPrompt(target.profile, cwd),
      tools: toolsFor(target.profile),
      cwd,
      spillDir: join(traceDir, "outputs"),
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
