#!/usr/bin/env bun
// Command line entry point. Each command lives in its own file under commands/.
import { accounts } from "./commands/accounts.ts";
import { chat } from "./commands/chat.ts";
import { run } from "./commands/run.ts";
import { USAGE, UsageError } from "./usage.ts";
import pkg from "../package.json" with { type: "json" };

async function main(argv: string[]): Promise<number> {
  const command = argv[0];
  if (command === "--version" || command === "-v" || command === "version") {
    process.stdout.write(`ah ${pkg.version}\n`);
    return 0;
  }
  // Help works after a command too (`ah run --help`); the rig reads it to see which flags this version has.
  if (!command || command === "help" || argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (command === "providers" || command === "login" || command === "logout") return accounts(command, argv[1]);
  if (command === "run") return run(argv.slice(1));
  if (command === "chat") return chat(argv.slice(1));
  throw new UsageError(`Unknown command "${command}".`);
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
