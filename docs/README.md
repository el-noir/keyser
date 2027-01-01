# Documentation

The pages are in three folders: `guides/` for using keyser, `reference/` for settings, the sandbox and releasing,
and `architecture/` for how the code is laid out.

## Using keyser

| Page | What it covers |
| --- | --- |
| [Quickstart](guides/quickstart.md) | Install, first run, update, remove, install from source |
| [The session](guides/session.md) | Every key and slash command, approvals, undo, effort, the proof check |
| [The desktop app](guides/desktop.md) | Chats, files, terminals and a browser in one window; building it, and what runs behind it |
| [From your phone](guides/phone.md) | Watch the agent and answer its questions from a phone on the same Wi-Fi; how that is kept safe |
| [Providers](guides/providers.md) | API keys, sign-ins, adding your own endpoint |
| [Settings](reference/settings.md) | Every setting, where a value comes from, the files in `~/.keyser` |
| [Sandbox](reference/sandbox.md) | What commands and file tools may touch, per system |
| [The web](guides/web.md) | Web search and page reading |
| [Questions, task lists and background commands](guides/work.md) | The tools that keep long work organised |
| [MCP servers and skills](guides/mcp.md) | Bringing the agent more tools and instructions |
| [The browser](guides/browser.md) | Driving the Chrome or Edge already installed |
| [Code checks and helpers](guides/code.md) | Type errors after edits, code lookups, helper agents |
| [Proof](guides/proof.md) | The proof receipt, `keyser fix`, whole-folder undo and replay |
| [Private mode](guides/private.md) | For code that must not leave your machine: a local model only, nothing else reachable, and a count of every request |
| [Memory](guides/memory.md) | Notes kept between sessions in two plain files: what the agent saves, what you can add or remove, what is kept out |
| [Plain words](guides/plain-words.md) | For people who do not write code: everyday words, each command explained before you say yes, the receipt in plain words |
| [Overnight](guides/overnight.md) | A list of tasks worked through with nobody watching: retries, limits, restarts, the budget, the report |
| [Security testing](guides/security-testing.md) | Authorised engagements: scope, findings, evidence and reports |

Files to copy are in [`examples/`](../examples).

## Working on keyser

| Page | What it covers |
| --- | --- |
| [Architecture](architecture/overview.md) | The packages and root folders, what one turn does, where a new thing belongs |
| [Releasing](reference/releasing.md) | Cutting a release and what the workflow checks |
| [Contributing](../CONTRIBUTING.md) | Setup, checks and house rules |
