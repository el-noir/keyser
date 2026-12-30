# agent-harness

A small, measured coding agent for the terminal, and the rig that scores it.

```sh
bash scripts/install-from-source.sh
packages/cli/bin/ah          # the first run asks for a provider, a key and a default model, then opens a session
```

Start with the [quickstart](docs/quickstart.md).

## Layout

| Folder | What it holds |
| --- | --- |
| [`packages/core/`](packages/core) | The engine: loop, tools, providers, model profiles, sandbox, trace. No terminal code |
| [`packages/cli/`](packages/cli) | The `ah` command, one file per command |
| [`packages/tui/`](packages/tui) | The full-screen session: transcript, composer, slash commands, approvals |
| [`docs/`](docs) | User docs: [quickstart](docs/quickstart.md), [providers](docs/providers.md), [settings](docs/settings.md), [sandbox](docs/sandbox.md) |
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
