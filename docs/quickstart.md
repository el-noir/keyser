# Quickstart

`ah` is a coding agent for the terminal. It runs on macOS and Linux. Until the first release ships a one-line
installer, install it from source.

## Install from source

```sh
git clone https://github.com/el-noir/agent-harness.git
cd agent-harness
bash scripts/install-from-source.sh          # fetches Bun if it is missing, installs dependencies
ln -s "$PWD/packages/cli/bin/ah" ~/.local/bin/ah   # optional: puts ah on your PATH
ah --version
```

The script needs only `bash`, `curl` and `tar`. It keeps its own copy of Bun in `.bun/` inside the repository and
changes nothing else on your machine.

## Give it a key

```sh
ah login anthropic        # paste the key when asked; it is saved readable only by you
ah providers              # lists every provider and whether it has a key
```

An environment variable such as `ANTHROPIC_API_KEY` works too. [Providers](providers.md) lists every provider,
how to add your own, and how to sign in with a ChatGPT plan.

## Run a task

```sh
cd your-project
ah run --model anthropic/claude-opus-5-6 --prompt "Fix the failing test in src/parser"
ah run --model openrouter/deepseek/deepseek-v4-flash --prompt-file task.md --max-turns 50
ah chat --model anthropic/claude-opus-5-6     # interactive, one line per message
```

`ah run` is headless: it never asks a question and never reads stdin. The streamed reply and tool calls go to
stderr, and the final reply alone goes to stdout. It exits 0 whenever the agent stopped on its own (finished,
hit the turn limit, or was refused), 1 when the harness itself failed, and 2 on bad arguments.

`ah --help` lists every flag. If the project has an `AGENTS.md` or `CLAUDE.md`, the agent reads it first.

## What keeps it safe

Commands run in a sandbox by default: the agent can read your files, write only inside the project folder, and has
no network. [Sandbox](sandbox.md) explains the flags.

## Where things are kept

| Path | What it holds |
| --- | --- |
| `~/.agent-harness/auth.json` | Keys saved by `ah login` |
| `~/.agent-harness/chatgpt.json` | The ChatGPT sign-in |
| `~/.agent-harness/providers.json` | Your own providers |
| `~/.agent-harness/traces/` | One folder per run: token counts, cost and every step |

Set `AH_HOME` to keep them somewhere else.
