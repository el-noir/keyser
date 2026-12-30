// The help text and the error that points to it.
export class UsageError extends Error {}

export const USAGE = `ah, a coding agent for your terminal.

Start working:
  ah                          Open a session in this folder (asks a few setup questions the first time)
  ah "fix the failing test"   Open a session with a first message
  ah -c                       Continue the last session in this folder
  ah -r                       Pick an earlier session to resume
  ah -p "explain this file"   Answer once and exit, for scripts
  ah run --prompt-file <path> The same from a file; never asks, never reads stdin

Set up:
  ah setup                    Pick a provider, sign in, and choose a default model
  ah login <provider>         Save an API key, or sign in with ChatGPT (ah login chatgpt)
  ah login chatgpt --debug    Show each sign-in step, with codes and tokens hidden
  ah login claude             Sign in with a Claude plan in your browser (paste the code it shows)
  ah login claude-code        Sign in through your own installed Claude Code (experimental)
  ah login search             Save a key for a web search service (Brave, Tavily, Exa, Firecrawl)
  ah mcp                      List, add, remove or trust MCP servers that bring the agent more tools
  ah skills                   List the skills the agent can load, and where to put one
  ah logout <provider>        Remove a saved key
  ah providers                List providers and whether each has a key
  ah model [provider/model]   Choose your default model from a list (arrow keys), or name it
  ah effort [level]           Choose how hard your default model thinks, from the levels it accepts
  ah models [provider]        List the models a provider serves
  ah init                     Write AGENTS.md for this project
  ah config                   Show every setting and the file that set it
  ah config set <name> <val>  Change a setting: model, sandbox, approvals, check, web
  ah doctor                   Check the install and say how to fix what is wrong
  ah --version                Print the version

Options:
  --model <provider>/<model>  Use this model instead of your default
  --effort <level>            How hard the model thinks, such as low, medium or high (see: ah effort)
  --prompt-file <path>        File holding the task
  --prompt, -p <text>         The task as text
  --session <id>              Resume the session whose id starts with this
  --trace-dir <dir>           Where summary.json and events.jsonl go (default ~/.ah/traces/<time>)
  --max-turns <n>             Most model calls (default 200)
  --max-cost <usd>            Stop when the known cost reaches this
  --cwd <dir>                 Working directory (default: current)
  --profile <file>            Use this model profile instead of a built-in one
  --base-url <url>            Override the provider's API address
  --sandbox <auto|on|off>     auto (default): sandbox commands where the system can; on: refuse to run without it
  --allow-net                 Let sandboxed commands use the network
  --allow-write <dir>         Also let the agent write here (repeatable)
  --check <command>           The agent may only finish once this passes, such as "bun test"
  --gate                      Without a check command: send the agent back if it changed files and proved nothing
  --no-gate                   Turn the check off for this run
  --no-web                    Keep the agent off the web for this run (no web search, no page reading)
  --approvals <mode>          When a session asks first: ask, auto-edit (default) or full-auto
  --plain                     Line-by-line session without the full-screen interface
  --quiet                     Print only the final reply

In a session, /help lists the commands. Esc interrupts the agent, Shift+Tab changes when it asks.
ah run and ah -p never ask: they are for scripts, and rely on the sandbox.
`;
