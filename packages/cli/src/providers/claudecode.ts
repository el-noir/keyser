// Runs the user's own installed Claude Code for a task, in place of keyser's engine. Claude Code does the work with its
// own tools, permission rules and sign-in; keyser starts it as published, shows what it reports, and never reads, stores
// or passes on a login. Anthropic's rules for this: https://code.claude.com/docs/en/legal-and-compliance
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { homeDir } from "@agent-harness/core/providers/registry.ts";
import { summarize, type RunStatus, type Trace } from "@agent-harness/core/trace.ts";
import { zeroUsage, type Message, type ToolResult, type Usage } from "@agent-harness/core/types.ts";
import type { RunResult } from "@agent-harness/core/loop/agent.ts";
import type { ApprovalMode } from "../config/settings.ts";

/** Said before the sign-in and in setup, so nobody takes this route without knowing what it is. */
export const CLAUDE_CODE_NOTICE = [
  "This runs the Claude Code program installed on this computer, signed in by you in that program.",
  "keyser starts it and shows its work. keyser never sees, stores or sends your Claude login.",
  "Claude Code works under its own permission rules here: keyser's sandbox, permission questions, /undo and proof check do not apply.",
  "Anthropic's rules on other programs using a Claude plan this way are not fully clear, and it can restrict accounts without notice.",
  "An Anthropic API key (the \"anthropic (Claude)\" entry) is the route its rules plainly allow.",
];

/** The provider name: `claude-code/<model>`, where the model is one Claude Code accepts, or `default` for its own choice. */
export const CLAUDE_CODE = "claude-code";
/**
 * Names to offer. Claude Code takes a family name, which it turns into that family's newest version, or an exact
 * version; both were checked against Claude Code 2.1.358. Any other name it accepts can be typed.
 */
export const CLAUDE_CODE_CHOICES: { id: string; note: string }[] = [
  { id: "default", note: "Claude Code's own choice for your plan" },
  { id: "fable", note: "newest Fable" },
  { id: "opus", note: "newest Opus" },
  { id: "sonnet", note: "newest Sonnet" },
  { id: "haiku", note: "newest Haiku, fastest" },
  { id: "claude-fable-5-2", note: "this exact version" },
  { id: "claude-opus-5-6", note: "this exact version" },
  { id: "claude-sonnet-5-6", note: "this exact version" },
  { id: "claude-haiku-5-5", note: "this exact version" },
];
/** The levels `claude --effort` takes, as its own help lists them (Claude Code 2.1.358). */
export const CLAUDE_CODE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const CLAUDE_CODE_MODELS = CLAUDE_CODE_CHOICES.map((c) => c.id);
export const isClaudeCode = (model: string) => model === CLAUDE_CODE || model.startsWith(`${CLAUDE_CODE}/`);

const windows = process.platform === "win32";

/**
 * Where the `claude` program is, or undefined. KEYSER_CLAUDE_BIN names it outright (a test, or an unusual install). Otherwise
 * the PATH is searched, then the folder Anthropic's installer uses, which a terminal opened before the install will not
 * have on its PATH yet. On Windows the program is claude.exe (Anthropic's installer, WinGet) or claude.cmd (older npm).
 */
export function findClaude(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.KEYSER_CLAUDE_BIN) return existsSync(env.KEYSER_CLAUDE_BIN) ? env.KEYSER_CLAUDE_BIN : undefined;
  const names = windows ? ["claude.exe", "claude.cmd", "claude.bat"] : ["claude"];
  const folders = [...(env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean), join(env.USERPROFILE || env.HOME || homedir(), ".local", "bin")];
  for (const folder of folders) for (const name of names) if (existsSync(join(folder, name))) return join(folder, name);
  return undefined;
}

/** One argument as cmd.exe needs it written. Only used for a .cmd or .bat program, which nothing but a shell can start. */
const cmdQuote = (arg: string) => (/^[\w\-./:=\\]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`);

/** How to start the program at `path` with these arguments: directly, or through cmd.exe for a .cmd or .bat file. */
export function launch(path: string, args: string[]): { command: string; args: string[]; shell: boolean } {
  if (!/\.(cmd|bat)$/i.test(path)) return { command: path, args, shell: false };
  return { command: [path, ...args].map(cmdQuote).join(" "), args: [], shell: true };
}

export const NOT_INSTALLED = "Claude Code is not installed on this computer. Run `keyser login claude-code`: it shows Anthropic's install command and can run it for you.";
export const NOT_SIGNED_IN = "Claude Code is not signed in. Run `keyser login claude-code`: it opens Claude Code's own sign-in. keyser never sees that login.";

/** Whether Claude Code is installed, and whether it says it is signed in. Asks the program itself; reads no file of its. */
export function claudeCodeStatus(): { installed: boolean; signedIn: boolean; text: string } {
  const path = findClaude();
  const call = (args: string[]) => {
    const l = launch(path!, args);
    return spawnSync(l.command, l.args, { encoding: "utf8", timeout: 20_000, shell: l.shell, windowsHide: true });
  };
  const version = path ? call(["--version"]) : undefined;
  if (!version || version.error || version.status !== 0) return { installed: false, signedIn: false, text: "not installed (keyser login claude-code)" };
  const auth = call(["auth", "status"]);
  // It prints JSON with loggedIn and exits 1 when signed out. An older version without the command counts as unknown: try it.
  let signedIn = !auth.error && auth.status === 0;
  try {
    const said = JSON.parse(auth.stdout) as { loggedIn?: unknown };
    if (typeof said.loggedIn === "boolean") signedIn = said.loggedIn;
  } catch {
    // Not JSON: the exit code stands.
  }
  return { installed: true, signedIn, text: signedIn ? "installed and signed in" : "installed, not signed in (keyser login claude-code)" };
}

/** Anthropic's own install command for this system, from https://code.claude.com/docs/en/setup, and how to run it. */
export function installCommand(): { shown: string; command: string; args: string[] } {
  if (windows) {
    const shown = "irm https://claude.ai/install.ps1 | iex";
    return { shown: `${shown}     (in PowerShell)`, command: "powershell.exe", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", shown] };
  }
  const shown = "curl -fsSL https://claude.ai/install.sh | bash";
  return { shown, command: "bash", args: ["-c", shown] };
}

/** Runs a program in this terminal and waits: the user sees it and answers it directly. Returns its exit code. */
function inTerminal(command: string, args: string[], shell = false): Promise<number> {
  // keyser stops reading the keyboard while the other program has the terminal, or the two would each take half the keys.
  process.stdin.pause();
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "inherit", shell });
    child.on("error", () => resolve(127));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

/** Runs Anthropic's installer in this terminal. Only called after the user said yes. */
export const runInstaller = () => {
  const i = installCommand();
  return inTerminal(i.command, i.args);
};

/**
 * Starts Claude Code's own sign-in (`claude auth login`) in this terminal. Claude Code opens the browser, talks to
 * Anthropic and keeps the login; keyser only waits for it to end and then asks it whether it is signed in.
 */
export async function claudeCodeSignIn(): Promise<boolean> {
  const path = findClaude();
  if (!path) return false;
  const l = launch(path, ["auth", "login"]);
  await inTerminal(l.command, l.args, l.shell);
  return claudeCodeStatus().signedIn;
}

/** Signs Claude Code out with its own command. */
export async function claudeCodeSignOut(): Promise<number> {
  const path = findClaude();
  if (!path) return 1;
  const l = launch(path, ["auth", "logout"]);
  return inTerminal(l.command, l.args, l.shell);
}

/** Claude Code's permission mode for each of keyser's. Its own rules and settings still decide every call. */
export const PERMISSION_MODE: Record<ApprovalMode, string> = { ask: "default", "auto-edit": "acceptEdits", "full-auto": "bypassPermissions" };

/** keyser's names for Claude Code's tools, so its work shows as the same cards. */
export function mapTool(name: string, input: Record<string, unknown>): [string, Record<string, unknown>] {
  switch (name) {
    case "Bash":
      return ["bash", { command: input.command }];
    case "Read":
      return ["read", { path: input.file_path, ...(input.offset ? { offset: input.offset } : {}) }];
    case "Write":
      return ["write", { path: input.file_path, content: input.content }];
    case "Edit":
      return ["edit", { path: input.file_path, old: input.old_string, new: input.new_string }];
    case "Grep":
    case "Glob":
      return ["search", { pattern: input.pattern, ...(input.path ? { path: input.path } : {}) }];
    default:
      return [name, input];
  }
}

/** Where keyser remembers which Claude Code conversation belongs to which of its own sessions. Ids only. */
const linksFile = () => join(homeDir(), "claude-code-sessions.json");
function loadLinks(): Record<string, string> {
  try {
    return existsSync(linksFile()) ? (JSON.parse(readFileSync(linksFile(), "utf8")) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export interface ClaudeCodeOptions {
  /** As given by the user: claude-code/<model>. */
  model: string;
  /** Passed to Claude Code as --effort. Left out, Claude Code uses its own setting. */
  effort?: string;
  cwd: string;
  trace: Trace;
  /** keyser's own session id, so `keyser -c` continues the same Claude Code conversation. */
  sessionKey?: string;
  mode: () => ApprovalMode;
  /** Command starts the user chose to always allow in keyser. Passed on as Claude Code allow rules. */
  allowed: () => string[];
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  onToolCall?: (name: string, input: Record<string, unknown>) => void;
  onToolResult?: (result: ToolResult) => void;
  /** Told when Claude Code refused a call for lack of permission. */
  onDenied?: (tool: string) => void;
}

type Json = Record<string, unknown>;
const blocks = (message: unknown): Json[] => {
  const content = (message as Json | undefined)?.content;
  return Array.isArray(content) ? (content as Json[]) : [];
};
const asText = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => (c as Json).text ?? "").join("") : "");

/** Stands where keyser's own agent would: the same four things the session uses. */
export class ClaudeCodeAgent {
  messages: Message[] = [];
  /** Shown beside a message typed mid-task, since Claude Code cannot take one while it works here. */
  readonly steerHint = "(goes with your next message: Claude Code cannot take one mid-task here)";
  private claudeSession: string | undefined;
  private queued: string[] = [];
  private usage: Usage = zeroUsage();
  private turns = 0;
  private cost: number | undefined;
  private activeMs = 0;

  constructor(private opts: ClaudeCodeOptions) {
    if (opts.sessionKey) this.claudeSession = loadLinks()[opts.sessionKey];
  }

  steer(text: string): void {
    this.queued.push(text);
  }

  /** Claude Code keeps its own checkpoints; keyser made none. */
  undo(): undefined {
    return undefined;
  }

  async run(task: string, signal?: AbortSignal): Promise<RunResult> {
    const { opts } = this;
    const startedAt = Date.now();
    const prompt = [...this.queued.splice(0), task].join("\n\n");
    this.messages.push({ role: "user", text: prompt });
    opts.trace.event("user", { text: prompt });

    const name = opts.model.split("/")[1];
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", PERMISSION_MODE[opts.mode()]];
    if (name && name !== "default") args.push("--model", name);
    if (opts.effort) args.push("--effort", opts.effort);
    if (this.claudeSession) args.push("--resume", this.claudeSession);
    // A quote or a percent sign cannot be passed safely through cmd.exe, so such a rule stays behind on Windows.
    const allowed = opts.allowed().filter((prefix) => !windows || !/["%]/.test(prefix)).map((prefix) => `Bash(${prefix} *)`);
    if (allowed.length) args.push("--allowedTools", allowed.join(","));

    const path = findClaude();
    let text = "";
    let streamed = false;
    let failure: string | undefined = path ? undefined : NOT_INSTALLED;
    let aborted = false;
    let signedOut = false;
    let denied: string[] = [];
    const names = new Map<string, string>();
    const handle = (event: Json) => {
      // Work done inside a subagent is reported through its parent call.
      if (event.parent_tool_use_id) return;
      if (event.type === "stream_event") {
        const delta = ((event.event as Json | undefined)?.delta ?? {}) as Json;
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          streamed = true;
          text += delta.text;
          opts.onText?.(delta.text);
        }
      } else if (event.type === "assistant") {
        if (event.error === "authentication_failed") signedOut = true;
        // Claude Code reports its own failures (not signed in, a refused request) as a message; the result carries it too.
        if (event.is_api_error_message === true || typeof event.error === "string") return;
        for (const block of blocks(event.message)) {
          if (block.type === "text" && typeof block.text === "string" && !streamed) {
            text += block.text;
            opts.onText?.(block.text);
          } else if (block.type === "tool_use") {
            const [tool, input] = mapTool(String(block.name), (block.input ?? {}) as Json);
            names.set(String(block.id), tool);
            opts.trace.event("tool_call", { name: tool, input });
            opts.onToolCall?.(tool, input);
          }
        }
      } else if (event.type === "user") {
        for (const block of blocks(event.message)) {
          if (block.type !== "tool_result") continue;
          const id = String(block.tool_use_id);
          opts.onToolResult?.({ id, name: names.get(id) ?? "tool", output: asText(block.content), isError: block.is_error === true });
        }
      } else if (event.type === "result") {
        if (event.api_error === "no_credential") signedOut = true;
        if (Array.isArray(event.permission_denials)) denied = (event.permission_denials as Json[]).map((d) => String(d.tool_name ?? "a tool"));
        // A run that never reached the model leaves no conversation worth returning to.
        if (typeof event.session_id === "string" && (event.is_error !== true || (typeof event.num_turns === "number" && event.num_turns > 0 && !signedOut))) this.link(event.session_id);
        const u = (event.usage ?? {}) as Record<string, number | undefined>;
        this.usage = { input: this.usage.input + (u.input_tokens ?? 0), output: this.usage.output + (u.output_tokens ?? 0), cacheRead: this.usage.cacheRead + (u.cache_read_input_tokens ?? 0), cacheWrite: this.usage.cacheWrite + (u.cache_creation_input_tokens ?? 0) };
        this.turns += typeof event.num_turns === "number" ? event.num_turns : 1;
        // Claude Code reports the conversation's running total, not this run's share.
        if (typeof event.total_cost_usd === "number") this.cost = event.total_cost_usd;
        if (typeof event.result === "string" && !text && event.is_error !== true) text = event.result;
        if (event.is_error === true) failure = typeof event.result === "string" && event.result ? event.result : `Claude Code stopped: ${String(event.subtype)}`;
      }
    };

    const stderr: string[] = [];
    const code = !path ? null : await new Promise<number | null>((resolve) => {
      const l = launch(path, args);
      const child = spawn(l.command, l.args, { cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"], shell: l.shell, windowsHide: true });
      const stop = () => {
        aborted = true;
        // SIGINT ends the turn cleanly, as Claude Code's own docs ask.
        child.kill("SIGINT");
      };
      signal?.addEventListener("abort", stop, { once: true });
      opts.signal?.addEventListener("abort", stop, { once: true });
      let buffer = "";
      child.stdout.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          try {
            handle(JSON.parse(line) as Json);
          } catch {
            // A line that is not JSON is not part of the protocol; leave it.
          }
        }
      });
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk.toString("utf8")));
      child.on("error", (err) => {
        failure = (err as NodeJS.ErrnoException).code === "ENOENT" ? NOT_INSTALLED : `Claude Code could not be started (${path}): ${err.message}`;
        resolve(null);
      });
      child.on("close", (exit) => {
        signal?.removeEventListener("abort", stop);
        opts.signal?.removeEventListener("abort", stop);
        resolve(exit);
      });
      child.stdin.on("error", () => {
        // It ended before reading the prompt; its exit says why.
      });
      child.stdin.end(prompt);
    });

    const errors = stderr.join("").trim();
    // The conversation keyser remembered is gone (cleared in Claude Code, or made in another folder): start a new one, once.
    if (this.claudeSession && !aborted && /No conversation found/i.test(`${errors}\n${failure ?? ""}`)) {
      this.forget();
      this.messages.pop();
      opts.trace.event("note", { text: "The earlier Claude Code conversation was not found. Started a new one." });
      return this.run(prompt, signal);
    }

    if (!failure && !aborted && code !== 0) failure = errors.split("\n").slice(-3).join("\n") || `Claude Code exited with code ${code}.`;
    if (signedOut || (failure && /not logged in|please run \/login|invalid api key|oauth token (has )?expired/i.test(failure))) failure = NOT_SIGNED_IN;
    for (const tool of new Set(denied)) opts.onDenied?.(tool);
    if (text) this.messages.push({ role: "assistant", text, toolCalls: [] });
    const status: RunStatus = aborted ? "aborted" : failure ? "error" : "done";
    this.activeMs += Date.now() - startedAt;
    const summary = summarize(opts.model, status, this.turns, this.usage, this.cost, this.activeMs, failure);
    opts.trace.event("end", { status, ...(failure ? { error: failure } : {}) });
    opts.trace.summary(summary);
    return { status, text, summary, ...(failure && !aborted ? { error: failure } : {}) };
  }

  private forget(): void {
    this.claudeSession = undefined;
    if (!this.opts.sessionKey) return;
    const links = loadLinks();
    delete links[this.opts.sessionKey];
    writeFileSync(linksFile(), JSON.stringify(links, null, 2) + "\n");
  }

  private link(claudeSession: string): void {
    this.claudeSession = claudeSession;
    if (!this.opts.sessionKey) return;
    const links = { ...loadLinks(), [this.opts.sessionKey]: claudeSession };
    mkdirSync(dirname(linksFile()), { recursive: true, mode: 0o700 });
    writeFileSync(linksFile(), JSON.stringify(links, null, 2) + "\n");
  }
}
