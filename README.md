<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/keyser-logo-dark.svg">
    <img src="assets/keyser-logo-light.svg" alt="Keyser" width="340">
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

Update later with `keyser update`. The desktop app's installer brings the `keyser` command with it.

Each one downloads a single program for your system from the [latest release](https://github.com/el-noir/keyser/releases/latest),
checks it against the release's checksums and puts it on your `PATH`. Nothing else is installed. Then:

```sh
cd your-project
keyser          # the first run asks for a provider, a key and a default model, then opens a session
```

The [quickstart](docs/guides/quickstart.md) covers the first run, updating, removing, and installing from source.

This is an early release: see the [changelog](CHANGELOG.md).

Keyser works with API keys from Anthropic, OpenAI, Gemini, OpenRouter and others, and with a ChatGPT plan sign-in. It
can also sign in with a Claude plan (`keyser login claude`), but Anthropic's terms do not allow that from programs other
than its own, and an account that does so can be limited. See [providers](docs/guides/providers.md).

## What it looks like

Keyser does not ask you to take its word for the work. `keyser fix` makes it show a test failing before the change
and passing after, and every task that changes files ends with a receipt built from what was recorded, not from
what the model says.

![A bug fixed test-first: the proof meter lights as the test fails, the code changes and the test passes](assets/demo.gif)

While it works, a proof meter under the working line lights up as each piece of evidence is seen: a command that
failed first, a change, and the same command passing after. The receipt at the end reports the same evidence.

![The receipt](assets/receipt.png)

`/replay` saves the whole session as one web page you can step through and share, and `/undo`, `/redo` and
`/rewind` put the folder back to any earlier point, including what commands changed. See [proof, undo and
replay](docs/guides/proof.md).

![A session replay in the browser](assets/replay.png)

Before a command runs where no sandbox can hold it, the agent asks. One key answers, and "always allow" stops it
asking about that command again.

![The permission question](assets/permission-question.png)

The first run is one screen: pick a provider, paste a key, choose a model, and start on a first task. Every step
has a way back, and a wrong key or a failed test says what to do next.

![First-time setup, from the provider to the first finished task](assets/onboarding.gif)

On a longer task, a panel gathers the files changed, the plan and the proof, and edits are drawn old beside new
with the changed part of each line marked. `/theme` changes the colours.

![A task with a plan: the edit old beside new, and the task panel above the typing box](assets/layout.gif)

The pictures are the program's real output with a stand-in model behind it. Colours follow your terminal's own
palette unless you pick a theme. [The session](docs/guides/session.md) describes every key and command.

## The desktop app (beta)

The same agent in a window: chats in tabs, with files, a code editor, terminals, a browser and your changes side by
side. It reads and saves the same keys, settings and conversations as the terminal. It carries
everything it needs, so the terminal version is not required.

| System | File |
| --- | --- |
| Windows, 64-bit | [keyser-desktop-windows-x64.exe](https://github.com/el-noir/keyser/releases/latest/download/keyser-desktop-windows-x64.exe) |
| Mac with Apple silicon | [keyser-desktop-mac-arm64.dmg](https://github.com/el-noir/keyser/releases/latest/download/keyser-desktop-mac-arm64.dmg) |
| Linux, 64-bit | [keyser-desktop-linux-x86_64.AppImage](https://github.com/el-noir/keyser/releases/latest/download/keyser-desktop-linux-x86_64.AppImage) |

[The desktop app](docs/guides/desktop.md) covers the first start and what each part does.

![The desktop app: a chat at work, the file it changed, a terminal and the project's files](assets/desktop.png)

## Layout

| Folder | What it holds |
| --- | --- |
| [`packages/core/`](packages/core) | The engine: the loop, the five base tools, providers and sign-ins, model profiles, the sandbox, the proof check, the trace. No terminal code |
| [`packages/tools/`](packages/tools) | The work tools: questions to the user, task lists, helper agents, background commands, skills, whole-folder undo |
| [`packages/web/`](packages/web) | Web search and page reading |
| [`packages/browser/`](packages/browser) | The browser the agent drives |
| [`packages/lsp/`](packages/lsp) | Language servers: type errors after edits, code lookups |
| [`packages/mcp/`](packages/mcp) | MCP servers |
| [`packages/security/`](packages/security) | Authorised security testing: scope, the lock on commands, findings, evidence, reports |
| [`packages/tui/`](packages/tui) | The full-screen session: screen and commands, components, first-time setup, themes and motion |
| [`packages/cli/`](packages/cli) | The `keyser` command, one file per command |
| [`packages/protocol/`](packages/protocol) | The messages an app and `keyser serve` exchange |
| [`packages/phone/`](packages/phone) | The page a phone loads to watch and answer the agent, and the lock on its link |
| [`apps/desktop/`](apps/desktop) | The desktop app for Windows, macOS and Linux |
| [`profiles/`](profiles) | Model families and providers as data. A new model or endpoint is usually a JSON change |
| [`themes/`](themes) | The colours of the named themes, one file each |
| [`skills/`](skills) | The skills that come inside every copy of Keyser: code review, debugging, commit messages, release notes, security review. Add one with a Markdown file |
| [`schemas/`](schemas) | JSON schemas for the settings, MCP and provider files, so an editor completes and checks them |
| [`assets/`](assets) | The logo, and the pictures and clips shown here |
| [`docs/`](docs) | [Index](docs/README.md), [architecture](docs/architecture/overview.md), [releasing](docs/reference/releasing.md), and user docs: [quickstart](docs/guides/quickstart.md), [providers](docs/guides/providers.md), [settings](docs/reference/settings.md), [sandbox](docs/reference/sandbox.md), [the web](docs/guides/web.md), [questions, task lists and background commands](docs/guides/work.md), [MCP servers and skills](docs/guides/mcp.md), [the browser](docs/guides/browser.md), [proof, undo and replay](docs/guides/proof.md), [security testing](docs/guides/security-testing.md), [code checks and helpers](docs/guides/code.md) |
| [`examples/`](examples) | Settings, providers, MCP servers, a skill, project instructions and a CI job to copy. Each is loaded by a test |
| [`tests/`](tests) | Tests that run the real `keyser` command the way a person does, with a stand-in model |
| [`docker/`](docker) | A container image that gives Keyser one project folder and nothing else of your machine |
| [`scripts/`](scripts) | Source install, the release build and the engine's line budget |

Dependencies point one way: `core` imports nothing from the other packages, and `cli` is the only place that wires
the parts together.

## Develop

```sh
bun install
bun run check                 # type check, tests, and the engine's 5,000-line budget
```

To build the release programs yourself: `bun scripts/build-release.ts` writes one archive per system into `dist/`.
Pushing a tag like `v0.2.0` runs the same build in CI, tries each program on its own system and publishes the release.

## License

[MIT](LICENSE)
