// Everything `ah run` and `ah chat` share: the flags, the provider, the sandbox, the agent and its trace.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Agent } from "@agent-harness/core/agent.ts";
import { accessToken } from "@agent-harness/core/auth/chatgpt.ts";
import { loadBuiltinProfiles, parseProfile } from "@agent-harness/core/profile.ts";
import { buildSystemPrompt, projectInstructions } from "@agent-harness/core/prompt.ts";
import { createProvider } from "@agent-harness/core/providers/index.ts";
import { loadProviders, resolveCredentials, resolveModel } from "@agent-harness/core/providers/registry.ts";
import { createSandbox, describeSandbox, type SandboxMode } from "@agent-harness/core/sandbox.ts";
import { toolsFor } from "@agent-harness/core/tools/index.ts";
import { FileTrace, summarize } from "@agent-harness/core/trace.ts";
import { zeroUsage } from "@agent-harness/core/types.ts";
import { UsageError } from "./usage.ts";

export interface Session {
  agent: Agent;
  traceDir: string;
  quiet: boolean;
  /** The task given with --prompt-file or --prompt, if any. */
  task: string | undefined;
  /** Writes progress to stderr unless --quiet was given. */
  err: (text: string) => void;
  /** Ends a streamed line that has no newline yet. */
  endLine: () => void;
  /** Puts the project's AGENTS.md or CLAUDE.md in front of the first message. */
  withInstructions: (task: string) => string;
}

/** Parses the flags, builds the agent, and hands it to `use`. A failure anywhere still leaves an error summary in the trace directory. */
export async function withSession(args: string[], use: (session: Session) => Promise<number>): Promise<number> {
  const { values } = parseArgs({
    args,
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

    return await use({
      agent,
      traceDir,
      quiet,
      task: values["prompt-file"] ? readFileSync(values["prompt-file"], "utf8") : values.prompt,
      err,
      endLine: () => {
        if (midLine) err("\n");
        midLine = false;
      },
      withInstructions: (task) => {
        const instructions = projectInstructions(cwd);
        return instructions ? `${instructions}\n\n${task}` : task;
      },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    trace.event("end", { status: "error", error: message });
    trace.summary(summarize(values.model, "error", 0, zeroUsage(), undefined, Date.now() - startedAt, message));
    throw e;
  }
}
