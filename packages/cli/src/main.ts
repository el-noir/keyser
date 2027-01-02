#!/usr/bin/env bun
// Command line entry point. Each command lives in its own file under commands/.
import { accounts } from "./commands/accounts.ts";
import { chat, effort, model } from "./commands/chat.ts";
import { config } from "./commands/config.ts";
import { doctor, models } from "./commands/doctor.ts";
import { init } from "./commands/init.ts";
import { mcp, skills } from "./commands/mcp.ts";
import { overnight } from "./commands/overnight.ts";
import { memory } from "./commands/memory.ts";
import { run } from "./commands/run.ts";
import { appCommand, update } from "./commands/update.ts";
import { updateNotice } from "./update/release.ts";
import { best } from "./commands/best.ts";
import { receipt, replay } from "./commands/proof.ts";
import { evidence, findings, report, scope } from "./commands/scope.ts";
import { BRIDGE_WORD, runBridge } from "@agent-harness/security/bridge.ts";
import { serveAccount } from "./serve/account.ts";
import { serveChat } from "./serve/chat.ts";
import { serveHub } from "./serve/hub.ts";
import { firstRun, setup } from "./commands/setup.ts";
import { moveOldHome } from "./config/home.ts";
import { loadSettings } from "./config/settings.ts";
import { interactive } from "./io/input.ts";
import { watchForFaults } from "./io/leaving.ts";
import { USAGE, UsageError } from "./io/usage.ts";
import pkg from "../package.json" with { type: "json" };

const COMMANDS = ["fix", "best", "overnight", "receipt", "replay", "scope", "findings", "report", "evidence", "providers", "login", "logout", "run", "chat", "setup", "models", "model", "doctor", "config", "init", "mcp", "skills", "update", "help", "version"];

/** How many single-letter changes turn one word into the other. */
export function distance(a: string, b: string): number {
  // rows[i][j]: changes to turn the first i letters of a into the first j of b. Swapping two neighbours counts as one.
  const rows: number[][] = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      let best = Math.min(rows[i - 1]![j]! + 1, row[j - 1]! + 1, rows[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      row.push(best);
    }
    rows.push(row);
  }
  return rows[a.length]![b.length]!;
}

/** The command a lone mistyped word was probably meant to be, such as "modle" for "model". Words of plain speech are left alone. */
export function nearCommand(word: string): string | undefined {
  if (!/^[a-z]{4,}$/.test(word) || COMMANDS.includes(word)) return undefined;
  return COMMANDS.find((c) => c.length >= 4 && distance(word, c) === 1);
}

/** The flag an unknown one was probably meant to be. */
export function nearFlag(flag: string): string | undefined {
  const known = [...new Set(USAGE.match(/--[a-z][a-z-]+/g) ?? [])];
  return known.map((k) => ({ k, d: distance(flag, k) })).filter((x) => x.d <= 2).sort((a, b) => a.d - b.d)[0]?.k;
}

/** Flags that mean "answer once and exit" when no command is named. */
const HEADLESS_FLAGS = ["-p", "--prompt", "--prompt-file"];

/** A terminal can be left standing in a folder that is gone. There is nothing to work on, and most of what follows would fail. */
function folderIsThere(): boolean {
  try {
    return Boolean(process.cwd());
  } catch {
    return false;
  }
}

async function main(argv: string[]): Promise<number> {
  const command = argv[0];
  const rest = argv.slice(1);
  if (command === "--version" || command === "-v" || command === "version") {
    process.stdout.write(`keyser ${pkg.version}\n`);
    return 0;
  }
  // Help works after a command too (`keyser run --help`); the rig reads it to see which flags this version has.
  if (command === "help" || argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (!folderIsThere()) throw new Error("The folder you are in was deleted or moved. Go to one that exists, and start keyser there.");
  const moved = moveOldHome();
  if (moved) process.stderr.write(moved + "\n");

  switch (command) {
    case "providers":
    case "login":
    case "logout":
      return accounts(command, rest[0], rest[1]);
    case "run":
      return run(rest);
    case "fix":
      // Headless when the task comes by flag, otherwise a session whose first message is the bug.
      return rest.some((arg) => HEADLESS_FLAGS.includes(arg)) ? run(["--fail-first", ...rest], { memory: true }) : chat(["--fail-first", ...rest], pkg.version);
    case "best":
      return best(rest);
    case "receipt":
      return receipt(rest);
    case "replay":
      return replay(rest);
    case "scope":
      return scope(rest);
    case "findings":
      return findings(rest);
    case "report":
      return report(rest, pkg.version);
    case "evidence":
      return evidence(rest);
    case "chat":
      return chat(rest, pkg.version);
    case "setup":
      return setup();
    case "models":
      return models(rest);
    case "model":
      return model(rest);
    case "effort":
      return effort(rest);
    case "doctor":
      return doctor(rest, pkg.version);
    case "config":
      return config(rest);
    case "init":
      return init(rest);
    case "mcp":
      return mcp(rest, pkg.version);
    case "skills":
      return skills();
    case "memory":
      return memory(rest);
    case "overnight":
      return overnight(rest);
    case "update":
      return update(rest, pkg.version);
    case "app-command":
      return appCommand(rest, pkg.version);
  }
  // For apps such as the desktop one, which speak JSON lines (packages/protocol). Not in the help: nobody types it.
  if (command === "serve" && rest[0] === "account") return serveAccount(pkg.version);
  if (command === "serve" && rest[0] === "chat") return serveChat(rest.slice(1), pkg.version);
  if (command === "serve" && rest[0] === "hub") return serveHub(pkg.version);
  // No command: `keyser -p "..."` answers once, anything else opens a session, with the words as its first message.
  if (argv.some((arg) => HEADLESS_FLAGS.includes(arg))) return run(argv, { memory: true });
  // One word that is nearly a command is far more likely a slip than a message for the agent.
  const meant = argv.length === 1 ? nearCommand(argv[0]!) : undefined;
  if (meant) throw new UsageError(`There is no command "${argv[0]}". Did you mean \`keyser ${meant}\`? To send the word to the agent as a message, run: keyser chat ${argv[0]}`);
  // On a first run in a terminal, set up before opening the session.
  if (interactive() && !argv.includes("--model") && !loadSettings(process.cwd()).values.model) {
    const first = await firstRun();
    if (first.code !== 0) return first.code;
    process.stderr.write("\n");
    // The task picked at the end of setup becomes the first message, unless words were already given.
    if (first.firstTask && !argv.some((arg) => !arg.startsWith("-"))) return chat([...argv, first.firstTask], pkg.version);
  }
  // Asked for private, nothing is sent out, not even to look for a newer version.
  const newer = interactive() && !argv.includes("--private") ? updateNotice(pkg.version) : undefined;
  if (newer) process.stderr.write(newer + "\n");
  return chat(argv, pkg.version);
}

// Inside the command sandbox of a security engagement the program is started again as the bridge to the scope
// proxy. It then serves connections until the sandbox ends, and never returns to the command line.
if (import.meta.main && process.argv[2] === BRIDGE_WORD) runBridge(process.argv[3]!, Number(process.argv[4]));
else if (import.meta.main) {
  watchForFaults();
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      let message = e instanceof Error ? e.message : String(e);
      // The argument parser's own wording goes on about positional arguments; say which flag, and the one it resembles.
      const unknown = (e as { code?: string })?.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? /'(-[^']*)'/.exec(message)?.[1]?.split("=")[0] : undefined;
      const near = unknown && nearFlag(unknown);
      if (unknown) message = near === unknown ? `${unknown} does not work with this command.` : `There is no option ${unknown}.${near ? ` Did you mean ${near}?` : ""}`;
      process.stderr.write(`keyser: ${message}\n`);
      if (e instanceof UsageError || String((e as { code?: unknown })?.code ?? "").startsWith("ERR_PARSE_ARGS")) process.stderr.write("\nRun `keyser --help` for the commands and flags.\n");
      process.exit(2);
    },
  );
}
