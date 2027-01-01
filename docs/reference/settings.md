# Settings

`keyser config` shows every setting, its value, and the file that set it.

| Setting | Values | What it does |
| --- | --- | --- |
| `model` | `<provider>/<model>` | The default model, used when `--model` is not given |
| `effort` | a level the model accepts, such as `low`, `medium`, `high` | How hard the model thinks. Unset: the model's own default. Choose it with `keyser effort`, `/effort` or `--effort`. See [The session](../guides/session.md#effort) |
| `sandbox` | `auto`, `on`, `off` | The default for `--sandbox`. See [Sandbox](sandbox.md) |
| `check` | a command, such as `bun test` | The agent may only call its work done once this passes. See [The session](../guides/session.md#the-proof-check) |
| `approvals` | `ask`, `auto-edit`, `full-auto` | When a session asks before the agent acts. See [The session](../guides/session.md) |
| `lsp` | `on`, `off` | Whether language servers may start, for type errors after edits and the `lsp` tool. Unset: yes inside the sandbox, otherwise after asking once per project. See [Code checks and helpers](../guides/code.md) |
| `budget` | US dollars, such as `0.50` | The most one task may cost. See [Proof, undo and replay](../guides/proof.md#a-budget-for-each-task) |
| `turns` | a whole number such as `500`, or `off` | The most model calls one message may take. Unset means no limit in a session you are watching and 1000 for `keyser run` and other unattended runs. `--max-turns` sets it for one run. A project file may lower it but not lift it. Whatever the limit, a run that repeats the same step with the same result is told once and then stopped |
| `animations` | `on`, `off` | Whether the interface moves: the spinner, the light across the working line, the welcome card arriving. On unless set to `off`. Also off when `NO_MOTION` or `KEYSER_NO_MOTION` is set, in CI, and when output is not a terminal |
| `theme` | `terminal`, `night`, `ember`, `ocean`, `daylight`, `mono` | The colours of the interface. `terminal` follows your terminal's own palette; the named themes need a terminal that shows full colour |
| `diff` | `auto`, `split`, `inline` | How an edit is drawn: old beside new, old above new, or beside when the window is wide enough |
| `panel` | `auto`, `on`, `off` | The panel of changed files, plan and proof while the agent works. `auto` shows it once there is something in it |
| `private` | `on`, `off` | Private mode, for code that must not leave your machine: a local model only, no web, browser or MCP servers, commands kept off the network, and a count of every request. Off unless set to `on`. Also `--private`. See [Private mode](../guides/private.md) |
| `memory` | `on`, `off` | Whether notes from earlier sessions are read in and the agent may save new ones. On unless set to `off`. Also `--no-memory`. See [Memory](../guides/memory.md) |
| `words` | `plain`, `technical` | Who the agent writes for. `plain` is everyday words for people who do not write code: each command is explained before you are asked, and the receipt is in plain words. `technical` unless set. Also `--words` and `/words`. See [Plain words](../guides/plain-words.md) |
| `gate` | `on`, `off` | The finish check: the agent is sent back if it changed files and proved nothing. On unless set to `off`. A `check` command replaces the built-in rule. See [The session](../guides/session.md#the-proof-check) |
| `web` | `on`, `off` | Whether the agent may search the web and read pages. On unless set to `off`. See [The web](../guides/web.md) |

```sh
keyser config set model anthropic/claude-opus-5-6
keyser config unset sandbox
```

`keyser config set` writes your own file, `~/.keyser/config.json`. `keyser config get model` prints one value alone, for scripts, and exits 1 when
it is not set. A model is checked when you set it: its provider must be one `keyser providers` lists.

## Where a value comes from

The first of these that sets a value wins:

1. A flag, such as `--model`.
2. An environment variable: `KEYSER_MODEL`.
3. `.keyser/config.local.json` in the project: your own overrides. Keep it out of git.
4. `.keyser/config.json` in the project: the team's settings, committed.
5. `~/.keyser/config.json`: your own defaults.

The project is the folder that holds `.git`, so the files are found from any subfolder.

A project file may set `sandbox` to `on`, `approvals` to `ask`, `gate` to `on`, `words` to `plain`, `private` to `on`, and `web`, `lsp` and `memory` to `off`, and nothing looser. It may not set `check`: that is a command run on your machine, so only you can set it. A repository you cloned cannot switch your sandbox
off: only a flag or your own file can.

## Your folder

| Path | What it holds |
| --- | --- |
| `~/.keyser/config.json` | Your settings |
| `~/.keyser/auth.json` | Keys saved by `keyser login`, readable only by you |
| `~/.keyser/chatgpt.json` | The ChatGPT sign-in |
| `~/.keyser/providers.json` | Your own providers. See [Providers](../guides/providers.md) |
| `~/.keyser/AGENTS.md` | Your instructions for every project |
| `~/.keyser/sessions/` | Saved sessions, one folder per project. Beside a session, `.steps` holds the steps of work that is going on or was cut off, and `.bak` the save before the last |
| `~/.keyser/traces/` | One folder per run: token counts, cost and every step |
| `~/.keyser/logs/` | What went wrong, when `keyser` stopped because of a fault of its own |

Set `KEYSER_HOME` to keep the folder somewhere else. A folder from an earlier version, `~/.ah` or `~/.agent-harness`, is renamed to
`~/.keyser` the first time you run `keyser`.

## A project's folder

```text
your-project/
├── AGENTS.md               instructions for the agent, committed
└── .keyser/
    ├── config.json         team settings, committed
    └── config.local.json   your overrides, git-ignored
```
