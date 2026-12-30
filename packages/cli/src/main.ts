#!/usr/bin/env bun
// Command line entry point. Each command lives in its own file under commands/.
import { accounts } from "./commands/accounts.ts";
import { chat, effort, model } from "./commands/chat.ts";
import { config } from "./commands/config.ts";
import { doctor, models } from "./commands/doctor.ts";
import { init } from "./commands/init.ts";
import { mcp, skills } from "./commands/mcp.ts";
import { run } from "./commands/run.ts";
import { setup } from "./commands/setup.ts";
import { moveOldHome } from "./config/home.ts";
import { loadSettings } from "./config/settings.ts";
import { interactive } from "./input.ts";
import { USAGE, UsageError } from "./usage.ts";
import pkg from "../package.json" with { type: "json" };

/** Flags that mean "answer once and exit" when no command is named. */
const HEADLESS_FLAGS = ["-p", "--prompt", "--prompt-file"];

async function main(argv: string[]): Promise<number> {
  const command = argv[0];
  const rest = argv.slice(1);
  if (command === "--version" || command === "-v" || command === "version") {
    process.stdout.write(`ah ${pkg.version}\n`);
    return 0;
  }
  // Help works after a command too (`ah run --help`); the rig reads it to see which flags this version has.
  if (command === "help" || argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE);
    return 0;
  }
  const moved = moveOldHome();
  if (moved) process.stderr.write(moved + "\n");

  switch (command) {
    case "providers":
    case "login":
    case "logout":
      return accounts(command, rest[0], rest[1]);
    case "run":
      return run(rest);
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
  }
  // No command: `ah -p "..."` answers once, anything else opens a session, with the words as its first message.
  if (argv.some((arg) => HEADLESS_FLAGS.includes(arg))) return run(argv);
  // On a first run in a terminal, set up before opening the session.
  if (interactive() && !argv.includes("--model") && !loadSettings(process.cwd()).values.model) {
    const code = await setup();
    if (code !== 0) return code;
    process.stderr.write("\n");
  }
  return chat(argv, pkg.version);
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`ah: ${e instanceof Error ? e.message : String(e)}\n`);
      if (e instanceof UsageError || (e as { code?: string })?.code?.startsWith("ERR_PARSE_ARGS")) process.stderr.write("\nRun `ah --help` for the commands and flags.\n");
      process.exit(2);
    },
  );
}
