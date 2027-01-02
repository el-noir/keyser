# Quickstart

`keyser` is a coding agent for the terminal. It runs on macOS, Linux and Windows.

## Install

macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/el-noir/keyser/main/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/el-noir/keyser/main/install.ps1 | iex
```

The installer downloads one program for your system from the latest release, checks it against the release's
`SHA256SUMS` and stops if they differ. It installs to `~/.local/bin/keyser`, or `%LOCALAPPDATA%\Programs\keyser\keyser.exe` on
Windows, where it also adds that folder to your user `PATH`. It needs no administrator rights and installs nothing
else: the program carries its own runtime.

| Setting | What it does |
| --- | --- |
| `KEYSER_VERSION=v0.1.0` | Install that release instead of the latest |
| `KEYSER_INSTALL_DIR=/some/folder` | Install there instead |
| `KEYSER_NO_PATH=1` | Windows: leave `PATH` alone |

To update, run the installer again. To remove `keyser`, delete that one file, and `~/.keyser` if you also want your settings,
saved keys and sessions gone.

You can also download an archive by hand from the releases page: `keyser-linux-x64`, `keyser-linux-arm64` (and `-musl`
builds for Alpine), `keyser-darwin-arm64` for Apple silicon, `keyser-darwin-x64` for Intel Macs and `keyser-windows-x64`.
The macOS programs are not signed by Apple. One downloaded by the installer runs as is; one downloaded in a browser
may need `xattr -d com.apple.quarantine keyser` first.

## Install from source

```sh
git clone https://github.com/el-noir/keyser.git
cd keyser
bash scripts/install-from-source.sh          # fetches Bun if it is missing, installs dependencies
mkdir -p ~/.local/bin && ln -s "$PWD/packages/cli/bin/keyser" ~/.local/bin/keyser
keyser --version
```

The script needs only `bash`, `curl` and `tar`. It keeps its own copy of Bun in `.bun/` inside the repository and
changes nothing else on your machine. If `keyser` is not found, add `~/.local/bin` to your `PATH`.

### Windows

No WSL is needed. In PowerShell:

```powershell
git clone https://github.com/el-noir/keyser.git
cd keyser
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

The script fetches Bun into `.bun\` inside the repository if it is missing, installs dependencies and adds
`packages\cli\bin` to your user `PATH` (`-NoPath` skips that). Open a new terminal and run `keyser`.

The agent runs its commands in Git Bash when [Git for Windows](https://git-scm.com/download/win) is installed,
which is what models handle best, and in PowerShell otherwise. Set `KEYSER_SHELL` to `powershell`, `bash` or a full
path to choose. `keyser doctor` shows which one is in use. Windows has no command sandbox yet; see [Sandbox](../reference/sandbox.md).

## First run

```sh
cd your-project
keyser
```

The first time, `keyser` opens a setup screen. A rail across the top shows the steps and where you are, your
answers so far stay under it, and the left arrow or Esc takes you back a step.

![First-time setup, from the provider to the first finished task](../../assets/onboarding.gif)

1. **Provider.** Providers that already work come first: a key in your environment, or Ollama or LM Studio
   running on this machine.
2. **Sign in**, only if it is missing. A pasted key is shown as dots and is checked with the provider before it is
   saved, readable only by you. A refused key says what the provider answered and lets you paste again.
3. **Model.** Your default, from the list the provider serves. One test message is sent, so a wrong key or model
   shows up now and not in the middle of a task. If it fails, the screen says why in plain words and offers to try
   again, pick another model or go back to the providers.
4. **Effort.** How hard the model thinks, when the model has levels.
5. **Permissions.** How often it asks before acting.
6. **First task.** A tour of the project, a run of its tests with a fix for what fails, or your own words.

In a narrow window the rail shortens to its marks and the name of the current step. When input is piped, setup asks
the same things as numbered lists.

Run `keyser setup` to change any of it later.

## Every day

| Command | What it does |
| --- | --- |
| `keyser` | Open a session in this folder |
| `keyser "fix the failing test"` | Open a session with a first message |
| `keyser -c` | Continue the last session in this folder |
| `keyser -r` | Pick an earlier session to resume |
| `keyser -p "explain this file"` | Answer once and exit. The reply alone goes to stdout, so it works in scripts |
| `keyser init` | Have the agent write `AGENTS.md` for this project |
| `keyser doctor` | Check the install and say how to fix what is wrong |

Inside a session, `/help` lists the commands and `/quit` leaves. Sessions are saved as you go.
[The session](session.md) covers the keys, the commands and when the agent asks before acting.

`--model <provider>/<model>` uses another model for one run. `keyser --help` lists every flag.

## Project instructions

The agent reads these before the first message, in this order, so the nearest file has the last word:

1. `~/.keyser/AGENTS.md`, your own instructions for every project.
2. `AGENTS.md`, or else `CLAUDE.md`, in each folder from the repository root down to where you started `keyser`.

It also gets the names of the files and folders at the top of the project and one level below, and the scripts in
`package.json`, so it need not look around first. Names that git leaves out are left out, and nothing is listed in a
folder that is no project, such as your home folder.

## What keeps it safe

Commands run in a sandbox by default: the agent can read your files, write only inside the project folder, and has
no network. [Sandbox](../reference/sandbox.md) explains the flags. A project's own settings can make the sandbox stricter and can
never switch it off. See [Settings](../reference/settings.md).

## When something is wrong

`keyser doctor` checks the settings folder, your default model, the provider's key with a real request, and the
sandbox, and prints a fix beside each problem. `keyser doctor --offline` skips the request.
