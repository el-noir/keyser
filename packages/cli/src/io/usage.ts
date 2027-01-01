// The help text and the error that points to it.
export class UsageError extends Error {}

export const USAGE = `keyser, a coding agent for your terminal.

Start working:
  keyser                          Open a session in this folder (asks a few setup questions the first time)
  keyser "fix the failing test"   Open a session with a first message
  keyser -c                       Continue the last session in this folder
  keyser -r                       Pick an earlier session to resume
  keyser -p "explain this file"   Answer once and exit, for scripts
  keyser run --prompt-file <path> The same from a file; never asks, never reads stdin
  keyser fix "the bug"            Fix a bug test-first: a test must fail before the change and pass after it
  keyser best "the task" -n 3     Try it several ways side by side and keep the attempt that proves itself
  keyser overnight tasks.md       Work through a list of tasks with nobody watching, and leave a report with proof
  keyser overnight status|stop    Show how far it is, or stop it. Run it again to carry on

Proof and history:
  keyser receipt [--md|--json]    The proof receipt of the last task here: what changed and what shows it works
                                  (--md ends with a "Proved by Keyser" badge when it is proved; --no-badge leaves it out)
  keyser replay [-o file.html]    Save the last session here as one web page that plays it back, to share

Security testing, for systems you have permission to test:
  keyser scope                    Show this folder's engagement: the targets, the dates, who gave permission
  keyser scope set ...            Hold sessions here to named targets: --target <host> --authorized-by "<who>"
  keyser scope add|on|off|clear   Add targets, switch the engagement off and on, or remove it
  keyser findings                 List findings: confirmed ones had their proof re-run by keyser itself
  keyser report [-f <format>]     Write the engagement report: md, html, pdf or sarif
  keyser evidence                 Check the log of everything that was sent, and that nobody changed it

Set up:
  keyser setup                    Pick a provider, sign in, and choose a default model
  keyser login <provider>         Save an API key, or sign in with ChatGPT (keyser login chatgpt)
  keyser login chatgpt --debug    Show each sign-in step, with codes and tokens hidden
  keyser login claude             Sign in with a Claude plan in your browser (paste the code it shows)
  keyser login claude-code        Sign in through your own installed Claude Code (experimental)
  keyser login search             Save a key for a web search service (Brave, Tavily, Exa, Firecrawl)
  keyser mcp                      List, add, remove or trust MCP servers that bring the agent more tools
  keyser memory                   Show what is remembered between sessions; add, forget or clear notes
  keyser skills                   List the skills the agent can load, and where to put one
  keyser logout <provider>        Remove a saved key
  keyser providers                List providers and whether each has a key
  keyser model [provider/model]   Choose your default model from a list (arrow keys), or name it
  keyser effort [level]           Choose how hard your default model thinks, from the levels it accepts
  keyser models [provider]        List the models a provider serves
  keyser init                     Write AGENTS.md for this project
  keyser config                   Show every setting and the file that set it
  keyser config set <name> <val>  Change a setting: model, sandbox, approvals, check, web
  keyser doctor                   Check the install and say how to fix what is wrong
  keyser update                   Replace this program with the newest release (--check only says if there is one)
  keyser --version                Print the version

Options:
  --model <provider>/<model>  Use this model instead of your default
  --effort <level>            How hard the model thinks, such as low, medium or high (see: keyser effort)
  --words plain|technical     Who the agent writes for: plain is everyday words for people who do not write code
  --prompt-file <path>        File holding the task
  --prompt, -p <text>         The task as text
  --session <id>              Resume the session whose id starts with this
  --trace-dir <dir>           Where summary.json and events.jsonl go (default ~/.keyser/traces/<time>)
  --max-turns <n|off>         Most model calls for one message (default: no limit in a session, 1000 for keyser run)
  --budget <usd>              The most one task may cost. The agent is told to wrap up near it, and stopped at it
  --max-cost <usd>            Stop when the known cost of the whole session reaches this
  --cwd <dir>                 Working directory (default: current)
  --profile <file>            Use this model profile instead of a built-in one
  --base-url <url>            Override the provider's API address
  --sandbox <auto|on|off>     auto (default): sandbox commands where the system can; on: refuse to run without it
  --allow-net                 Let sandboxed commands use the network
  --allow-write <dir>         Also let the agent write here (repeatable)
  --check <command>           The agent may only finish once this passes, such as "bun test"
  --fail-first                Only accept work once a command failed before the change and passed after it
  --no-gate                   Turn the finish check off for this run. It is on by default: the agent is sent
                              back if it changed files and then proved nothing
  --no-scope                  Ignore this folder's security engagement for this run
  --private                   Nothing leaves this machine: a local model only, no web, commands kept off the network
  --no-memory                 Do not read or save notes from earlier sessions in this run
  --no-save                   Do not keep the conversation of keyser run or keyser -p, so keyser -c cannot carry on with it
  --no-web                    Keep the agent off the web for this run (no web search, no page reading)
  --approvals <mode>          When a session asks first: ask, auto-edit (default) or full-auto
  --plain                     Line-by-line session without the full-screen interface
  --quiet                     Print only the final reply

In a session, /help lists the commands. Esc interrupts the agent, Shift+Tab changes when it asks.
keyser run and keyser -p never ask: they are for scripts, and rely on the sandbox.
`;
