# agent-harness

A small, measured coding agent for the terminal, and the rig that scores it.

```sh
bash scripts/install-from-source.sh
packages/cli/bin/ah          # the first run asks for a provider, a key and a default model, then opens a session
```

Start with the [quickstart](docs/quickstart.md).

## What it looks like

A session: your message, each thing the agent did as a card with its diff or output, then its reply. The footer shows
the model, how often it asks, the sandbox, the folder and what has been used.

![A session](docs/images/session.png)

Before a command runs where no sandbox can hold it, the agent asks. One key answers, and "always allow" stops it
asking about that command again.

![The permission question](docs/images/permission-question.png)

The first run is three choices with the arrow keys.

![First-time setup](docs/images/setup.png)

The pictures are the program's real output with a stand-in model behind it. Colours follow your terminal's own
palette. [The session](docs/session.md) describes every key and command.

## Layout

| Folder | What it holds |
| --- | --- |
| [`packages/core/`](packages/core) | The engine: loop, tools, providers, model profiles, sandbox, trace. No terminal code |
| [`packages/tools/`](packages/tools) | Tools beyond the engine's five: web search and page reading, questions to the user, task lists, background commands, MCP servers, skills, the browser, language servers and helper agents. Kept out of the engine so its line budget holds |
| [`packages/cli/`](packages/cli) | The `ah` command, one file per command |
| [`packages/tui/`](packages/tui) | The full-screen session: transcript, composer, slash commands, approvals |
| [`docs/`](docs) | User docs: [quickstart](docs/quickstart.md), [providers](docs/providers.md), [settings](docs/settings.md), [sandbox](docs/sandbox.md), [the web](docs/web.md), [questions, task lists and background commands](docs/work.md), [MCP servers and skills](docs/mcp.md), [the browser](docs/browser.md), [code checks and helpers](docs/code.md) |
| [`scripts/`](scripts) | Source install and the engine's line budget |
| [`rig/`](rig) | The measuring rig: task sets, baseline agents, scoring report |

Dependencies point one way: `core` imports nothing from `cli`, and `cli` is the only place that wires the parts
together. The rig measures any agent that meets the contract in [`rig/CONTRACT.md`](rig/CONTRACT.md).

## Develop

```sh
bun install
bun run check                 # type check, tests, and the engine's 5,000-line budget
cd rig && uv run pytest -q    # the rig's own tests
```
