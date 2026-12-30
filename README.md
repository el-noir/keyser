<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/keyser-logo-dark.svg">
    <img src="docs/images/keyser-logo-light.svg" alt="Keyser" width="340">
  </picture>
</p>

<p align="center"><b>The greatest trick an agent ever pulled was making your bugs disappear.</b></p>

A small, measured coding agent for the terminal. The command is `keyser`.

## Install

macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/el-noir/keyser/main/install.sh | sh
```

Windows, in PowerShell (no WSL needed):

```powershell
irm https://raw.githubusercontent.com/el-noir/keyser/main/install.ps1 | iex
```

Each one downloads a single program for your system from the [latest release](https://github.com/el-noir/keyser/releases/latest),
checks it against the release's checksums and puts it on your `PATH`. Nothing else is installed. Then:

```sh
cd your-project
keyser          # the first run asks for a provider, a key and a default model, then opens a session
```

The [quickstart](docs/quickstart.md) covers the first run, updating, removing, and installing from source.

This is an early release: see the [changelog](CHANGELOG.md).

Keyser works with API keys from Anthropic, OpenAI, Gemini, OpenRouter and others, and with a ChatGPT plan sign-in. It
can also sign in with a Claude plan (`keyser login claude`), but Anthropic's terms do not allow that from programs other
than its own, and an account that does so can be limited. See [providers](docs/providers.md).

## What it looks like

Keyser does not ask you to take its word for the work. `keyser fix` makes it show a test failing before the change
and passing after, and every task that changes files ends with a receipt built from what was recorded, not from
what the model says.

![A bug fixed test-first: the proof meter lights as the test fails, the code changes and the test passes](docs/images/demo.gif)

While it works, a proof meter under the working line lights up as each piece of evidence is seen: a command that
failed first, a change, and the same command passing after. The receipt at the end reports the same evidence.

![The receipt](docs/images/receipt.png)

`/replay` saves the whole session as one web page you can step through and share, and `/undo`, `/redo` and
`/rewind` put the folder back to any earlier point, including what commands changed. See [proof, undo and
replay](docs/proof.md).

![A session replay in the browser](docs/images/replay.png)

Before a command runs where no sandbox can hold it, the agent asks. One key answers, and "always allow" stops it
asking about that command again.

![The permission question](docs/images/permission-question.png)

The first run is one screen: pick a provider, paste a key, choose a model, and start on a first task. Every step
has a way back, and a wrong key or a failed test says what to do next.

![First-time setup, from the provider to the first finished task](docs/images/onboarding.gif)

On a longer task, a panel gathers the files changed, the plan and the proof, and edits are drawn old beside new
with the changed part of each line marked. `/theme` changes the colours.

![A task with a plan: the edit old beside new, and the task panel above the typing box](docs/images/layout.gif)

The pictures are the program's real output with a stand-in model behind it. Colours follow your terminal's own
palette unless you pick a theme. [The session](docs/session.md) describes every key and command.

## Layout

| Folder | What it holds |
| --- | --- |
| [`packages/core/`](packages/core) | The engine: loop, tools, providers, model profiles, sandbox, trace. No terminal code |
| [`packages/tools/`](packages/tools) | Tools beyond the engine's five: web search and page reading, questions to the user, task lists, background commands, MCP servers, skills, the browser, language servers and helper agents. Kept out of the engine so its line budget holds |
| [`packages/cli/`](packages/cli) | The `keyser` command, one file per command |
| [`packages/tui/`](packages/tui) | The full-screen session: transcript, composer, slash commands, approvals |
| [`docs/`](docs) | [Index](docs/README.md), [architecture](docs/architecture.md), [releasing](docs/releasing.md), and user docs: [quickstart](docs/quickstart.md), [providers](docs/providers.md), [settings](docs/settings.md), [sandbox](docs/sandbox.md), [the web](docs/web.md), [questions, task lists and background commands](docs/work.md), [MCP servers and skills](docs/mcp.md), [the browser](docs/browser.md), [proof, undo and replay](docs/proof.md), [security testing](docs/security-testing.md), [code checks and helpers](docs/code.md) |
| [`examples/`](examples) | Settings, providers, MCP servers, a skill, project instructions and a CI job to copy. Each is loaded by a test |
| [`scripts/`](scripts) | Source install, the release build and the engine's line budget |

Dependencies point one way: `core` imports nothing from `cli`, and `cli` is the only place that wires the parts
together.

## Develop

```sh
bun install
bun run check                 # type check, tests, and the engine's 5,000-line budget
```

To build the release programs yourself: `bun scripts/build-release.ts` writes one archive per system into `dist/`.
Pushing a tag like `v0.2.0` runs the same build in CI, tries each program on its own system and publishes the release.

## License

[MIT](LICENSE)
