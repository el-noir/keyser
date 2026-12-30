// Everything `ah run` and the interactive session share: the flags, the settings, the provider, the sandbox, the agent and its trace.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Agent } from "@agent-harness/core/agent.ts";
import { accessToken } from "@agent-harness/core/auth/chatgpt.ts";
import { loadBuiltinProfiles, parseProfile } from "@agent-harness/core/profile.ts";
import { buildSystemPrompt, projectInstructions } from "@agent-harness/core/prompt.ts";
import { createProvider } from "@agent-harness/core/providers/index.ts";
import { homeDir, loadProviders, resolveCredentials, resolveModel } from "@agent-harness/core/providers/registry.ts";
import { createSandbox, describeSandbox, type SandboxMode } from "@agent-harness/core/sandbox.ts";
import { toolsFor } from "@agent-harness/core/tools/index.ts";
import { FileTrace, summarize } from "@agent-harness/core/trace.ts";
import { zeroUsage } from "@agent-harness/core/types.ts";
import { loadSettings } from "../config/settings.ts";
import { UsageError } from "../usage.ts";
import { listSessions, type SavedSession } from "./store.ts";

export interface Session {
  agent: Agent;
  /** The model in use, as <provider>/<model>. */
  model: string;
  cwd: string;
  traceDir: string;
  quiet: boolean;
  /** The task given with --prompt-file, --prompt or as plain words, if any. */
  task: string | undefined;
  /** The saved session being continued, when -c, -r or --session was given. */
  resumed: SavedSession | undefined;
  /** One line on how commands are confined, for the session header. */
  sandboxNote: string;
  /** Writes progress to stderr unless --quiet was given. */
  err: (text: string) => void;
  /** Ends a streamed line that has no newline yet. */
  endLine: () => void;
  /** Puts the project's AGENTS.md or CLAUDE.md in front of the first message. */
  withInstructions: (task: string) => string;
}

/** Parses the flags, builds the agent, and hands it to `use`. A failure anywhere still leaves an error summary in the trace directory. */
export async function withSession(args: string[], use: (session: Session) => Promise<number>, pick?: (sessions: SavedSession[]) => Promise<SavedSession | undefined>): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      continue: { type: "boolean", short: "c", default: false },
      resume: { type: "boolean", short: "r", default: false },
      session: { type: "string" },
      model: { type: "string" },
      "prompt-file": { type: "string" },
      prompt: { type: "string", short: "p" },
      "trace-dir": { type: "string" },
      "max-turns": { type: "string" },
      "max-cost": { type: "string" },
      cwd: { type: "string" },
      profile: { type: "string" },
      "base-url": { type: "string" },
      sandbox: { type: "string" },
      "allow-net": { type: "boolean", default: false },
      "allow-write": { type: "string", multiple: true },
      quiet: { type: "boolean", default: false },
    },
  });
  const cwd = resolve(values.cwd ?? process.cwd());
  const settings = loadSettings(cwd);
  for (const warning of settings.warnings) process.stderr.write(`ah: ${warning}\n`);

  let resumed: SavedSession | undefined;
  if (values.continue || values.resume || values.session) {
    const saved = listSessions(cwd);
    if (values.session) resumed = saved.find((s) => s.id.startsWith(values.session!));
    else if (values.continue) resumed = saved[0];
    else resumed = await pick?.(saved);
    if (!resumed) throw new UsageError(values.session ? `No saved session here starts with "${values.session}".` : saved.length ? "No session was picked." : `No saved sessions for ${cwd}.`);
  }

  // A resumed session keeps its model unless another is asked for: the saved turns were written for that model's provider.
  const model = values.model ?? resumed?.model ?? settings.values.model;
  if (!model) throw new UsageError("No model is chosen yet. Run `ah setup` to pick one, or pass --model <provider>/<model>.");
  const sandboxMode = values.sandbox ?? settings.values.sandbox ?? "auto";
  const traceDir = resolve(values["trace-dir"] ?? join(homeDir(), "traces", new Date().toISOString().replace(/[:.]/g, "-")));
  const trace = new FileTrace(traceDir);
  const startedAt = Date.now();

  // From here on a failure is the harness's own, and the trace directory must still say so.
  try {
    const override = values.profile ? parseProfile(readFileSync(values.profile, "utf8"), values.profile) : undefined;
    const target = resolveModel(model, loadBuiltinProfiles(), loadProviders(), override);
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
    if (!["auto", "on", "off"].includes(sandboxMode)) throw new UsageError("--sandbox must be auto, on or off.");
    const sandbox = createSandbox({
      mode: sandboxMode as SandboxMode,
      cwd,
      allowNet: values["allow-net"],
      extraWritable: [traceDir, ...(values["allow-write"] ?? []).map((d) => resolve(d))],
    });
    if (sandbox.enabled && sandbox.backend === "none") err("ah: no command sandbox works on this system (bubblewrap or sandbox-exec). File writes are still limited to the working directory; commands are not.\n");
    let midLine = false;
    const agent = new Agent({
      provider,
      profile: target.profile,
      model,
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

    if (resumed) agent.messages.push(...resumed.messages);

    return await use({
      agent,
      model,
      cwd,
      traceDir,
      quiet,
      task: values["prompt-file"] ? readFileSync(values["prompt-file"], "utf8") : (values.prompt ?? (positionals.length ? positionals.join(" ") : undefined)),
      resumed,
      sandboxNote: !sandbox.enabled ? "sandbox off" : sandbox.backend === "none" ? "file writes limited to this folder, commands not sandboxed" : `sandbox on${sandbox.allowNet ? ", network allowed" : ", no network"}`,
      err,
      endLine: () => {
        if (midLine) err("\n");
        midLine = false;
      },
      withInstructions: (task) => {
        const instructions = projectInstructions(cwd, homeDir());
        return instructions ? `${instructions}\n\n${task}` : task;
      },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    trace.event("end", { status: "error", error: message });
    trace.summary(summarize(model, "error", 0, zeroUsage(), undefined, Date.now() - startedAt, message));
    throw e;
  }
}
