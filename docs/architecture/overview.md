# Architecture

Keyser is nine packages in one Bun workspace, with its data beside them at the root. Dependencies point one way:
`core` knows nothing about the others, each tool package knows only `core` (and `browser` uses `web`'s address
guard), and `cli` is the only place that wires everything together.

```
                    ┌──▶ packages/tui ───────────────┐
                    ├──▶ packages/tools ─────────────┤
packages/cli  ──────┼──▶ packages/web ◀── browser ───┼──▶ packages/core ──▶ profiles/
                    ├──▶ packages/mcp ◀── lsp ───────┤
                    └──▶ packages/security ──────────┘
```

| Package | What it owns | Where to look |
| --- | --- | --- |
| `core` | The loop and everything a headless run needs | `loop/` (the agent loop, the system prompt, summarising long sessions), `providers/` (one file per wire format), `auth/` (plan sign-ins), `model/` (profiles: per-model behaviour as data), `tools/` (read, write, edit, search, bash), `sandbox/` (per system, and the shell), `proof/` (the completion gate and checkpoints), `trace.ts`, `types.ts` |
| `tools` | The work tools | `ask.ts`, `todo.ts`, `task.ts` (helper agents), `jobs.ts` (background commands), `skills.ts`, `snapshots.ts` (whole-folder undo) |
| `web` | Web search and page reading | `search.ts`, `fetch.ts`, `html.ts`, `net.ts` (keeps requests off private addresses) |
| `browser` | A browser driven over the DevTools protocol | `cdp.ts`, `tool.ts` |
| `lsp` | Language servers | `client.ts`, `tool.ts` |
| `mcp` | Model Context Protocol servers | `client.ts`, `hub.ts` |
| `security` | Authorised security testing | `scope.ts`, `proxy.ts` and `bridge.ts` (the lock on commands), `findings.ts`, `evidence.ts`, `report.ts` |
| `tui` | The full-screen session | `session/` (the screen, slash commands, approvals, the interface `cli` implements), `components/` (tool cards, task panel, proof meter, footer, welcome card), `setup/` (first-time setup), `style/` (themes and motion) |
| `cli` | The `keyser` command | `main.ts` (dispatch), `commands/` (one file per command), `session/` (opening, saving and resuming), `config/` (settings, MCP lists, trust), `providers/` (model lists, Claude Code), `proof/` (receipt and replay), `io/` (prompts and help text) |

At the root:

| Folder | What it holds |
| --- | --- |
| `profiles/` | `models/*.json`, one per model family, and `providers.json`. Imported by `core` |
| `themes/` | The colours of the named themes. Imported by `tui` |
| `assets/` | The logo, and the pictures and clips the README and docs show |
| `docs/` | `guides/` for using keyser, `reference/` for settings, sandbox and releasing, `architecture/` for this page |
| `examples/` | Settings, provider, MCP and skill files to copy |
| `scripts/` | The release build, the from-source installers, the line budget |
| `benchmarks/` | The measuring rig, a separate Python project |

Each package keeps its tests in `test/`, laid out like its `src/`.

`core` has a hard budget of 5,000 lines, checked by `bun run budget`. The budget is the design: the loop stays small
enough to read in one sitting, and features that are not the loop live in the other packages.

## One turn

1. `cli` resolves the model name to a provider and a profile, builds the tool list and creates an `Agent`.
2. `Agent.run` sends the conversation to the provider. Each provider file turns the common message shape into one
   wire format (Anthropic, OpenAI chat, OpenAI responses, Google) and streams the answer back.
3. For each tool call the agent asks its `approve` hook when one is set. The session answers from the approval
   mode, the always-allowed list, or the person.
4. The tool runs. File tools are limited to the project folder; `bash` runs inside the sandbox where one works.
   A turn that changes files records a checkpoint first, which is what `/undo` restores.
5. The result goes back to the model, and the loop repeats until the model answers without a tool call.
6. If a check command is set, the completion gate runs it before the answer is accepted, and pushes back with
   the failure when it does not pass.
7. Every step is written to the trace folder, with token counts and cost in `summary.json`.

## Model behaviour is data

A profile (`profiles/models/*.json`) says which wire a model family uses, its output limit, tool-output cap,
prices, and the effort levels each model accepts. A provider entry (`profiles/providers.json`, plus the
user's `~/.keyser/providers.json`) says where to send requests and which key to use. Supporting a new model or
endpoint is normally a JSON change, not a code change. Both files are imported, so they travel inside the
compiled program.

## Where a new thing belongs

| You are adding | Put it in |
| --- | --- |
| A model or an endpoint | `profiles/models/` or `profiles/providers.json` |
| A theme | A file in `themes/`; see its README |
| Something an app needs from the agent | A method or event in `packages/protocol/src/messages.ts`, answered in `cli/src/serve/` |
| A part of the desktop app | A folder in `apps/desktop/src/renderer/features/` |
| A tool | The package it belongs to, or `packages/tools/src/`; registered in `cli/src/session/open.ts` |
| A slash command | `tui/src/session/slash.ts`, with what it needs added to `host.ts` and implemented in `cli/src/commands/chat.ts` |
| A command-line command | A file in `cli/src/commands/`, a `case` in `main.ts`, a line in `io/usage.ts` |
| A setting | `cli/src/config/settings.ts` and a row in `docs/reference/settings.md` |

## Apps

`keyser serve` runs the agent for a program instead of a terminal. An app starts `keyser serve account` once for keys,
models and settings, and `keyser serve chat` for each open conversation, then exchanges one JSON message per line with
it. The session, the rules for asking, undo and what is saved are the same code the terminal uses. `apps/desktop` is
built on it.

`keyser serve hub` stands between conversations and the screens that show them. It starts the `serve chat` programs,
keeps each one running whether or not anything is watching, and remembers what each has come to, so a screen that
attaches in the middle of the work is sent all of it and then what follows. Any number of screens can watch and steer
the same conversation. The desktop app is the first screen, over standard input and output, and it stays alive with its
window hidden while a conversation works. Another kind of screen is added in `cli/src/serve/hub.ts` by calling
`Hub.connect` with its own way to send a line; the messages are in `packages/protocol/src/hub.ts`.

A phone is the second kind of screen. `cli/src/serve/phone.ts` is the door it comes in by: while the person has it
turned on, the hub listens on the local network, serves the page in `packages/phone/page` (bundled into the program
through an HTML import), and speaks the link in `packages/protocol/src/phone.ts` over a WebSocket. The door lets a
phone ask for six things only (the list, watch, stop watching, send, stop, answer) and passes on only the events named
in `PHONE_SEES`. Getting in takes a one-time code shown by the desktop app and a yes there. Every message after the
two opening lines is sealed by `packages/phone/src/seal.ts`, which both sides share, because a page served over plain
http gets no encryption from the browser.

## Benchmarks

`benchmarks/` is a separate Python project that runs agents on fixed tasks and scores them. It launches keyser only through
the contract in `benchmarks/CONTRACT.md` (`keyser run` and the trace files), so the two can change independently as long
as the contract holds.
