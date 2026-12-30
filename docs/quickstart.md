# Quickstart

`ah` is a coding agent for the terminal. It runs on macOS, Linux and Windows. Until the first release ships a one-line
installer, install it from source.

## Install from source

```sh
git clone https://github.com/el-noir/agent-harness.git
cd agent-harness
bash scripts/install-from-source.sh          # fetches Bun if it is missing, installs dependencies
mkdir -p ~/.local/bin && ln -s "$PWD/packages/cli/bin/ah" ~/.local/bin/ah
ah --version
```

The script needs only `bash`, `curl` and `tar`. It keeps its own copy of Bun in `.bun/` inside the repository and
changes nothing else on your machine. If `ah` is not found, add `~/.local/bin` to your `PATH`.

### Windows

No WSL is needed. In PowerShell:

```powershell
git clone https://github.com/el-noir/agent-harness.git
cd agent-harness
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

The script fetches Bun into `.bun\` inside the repository if it is missing, installs dependencies and adds
`packages\cli\bin` to your user `PATH` (`-NoPath` skips that). Open a new terminal and run `ah`.

The agent runs its commands in Git Bash when [Git for Windows](https://git-scm.com/download/win) is installed,
which is what models handle best, and in PowerShell otherwise. Set `AH_SHELL` to `powershell`, `bash` or a full
path to choose. `ah doctor` shows which one is in use. Windows has no command sandbox yet; see [Sandbox](sandbox.md).

## First run

```sh
cd your-project
ah
```

The first time, `ah` asks four things and then opens a session:

1. **Which provider.** Providers that already work come first: a key in your environment, or Ollama or LM Studio
   running on this machine.
2. **The key or sign-in**, only if it is missing. What you paste is not shown, and it is saved readable only by you.
3. **Which model** is your default, from the list the provider serves.
4. **A test request**, so a wrong key or model name shows up now and not in the middle of a task.

Run `ah setup` to change any of it later.

## Every day

| Command | What it does |
| --- | --- |
| `ah` | Open a session in this folder |
| `ah "fix the failing test"` | Open a session with a first message |
| `ah -c` | Continue the last session in this folder |
| `ah -r` | Pick an earlier session to resume |
| `ah -p "explain this file"` | Answer once and exit. The reply alone goes to stdout, so it works in scripts |
| `ah init` | Have the agent write `AGENTS.md` for this project |
| `ah doctor` | Check the install and say how to fix what is wrong |

Inside a session, `/help` lists the commands and `/quit` leaves. Sessions are saved as you go.
[The session](session.md) covers the keys, the commands and when the agent asks before acting.

`--model <provider>/<model>` uses another model for one run. `ah --help` lists every flag.

## Project instructions

The agent reads these before the first message, in this order, so the nearest file has the last word:

1. `~/.ah/AGENTS.md`, your own instructions for every project.
2. `AGENTS.md`, or else `CLAUDE.md`, in each folder from the repository root down to where you started `ah`.

## What keeps it safe

Commands run in a sandbox by default: the agent can read your files, write only inside the project folder, and has
no network. [Sandbox](sandbox.md) explains the flags. A project's own settings can make the sandbox stricter and can
never switch it off. See [Settings](settings.md).

## When something is wrong

`ah doctor` checks the settings folder, your default model, the provider's key with a real request, and the
sandbox, and prints a fix beside each problem. `ah doctor --offline` skips the request.
