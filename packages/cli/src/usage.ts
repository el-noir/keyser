// The help text and the error that prints it.
export class UsageError extends Error {}

export const USAGE = `Usage:
  ah run  --model <provider>/<model> (--prompt-file <path> | --prompt <text>) [options]
  ah chat --model <provider>/<model> [options]
  ah login <provider>         Save an API key (read from stdin), or sign in with ChatGPT (ah login chatgpt)
  ah logout <provider>        Remove a saved key
  ah providers                List providers and whether each has a key
  ah --version                Print the version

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
