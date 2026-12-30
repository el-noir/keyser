# Architecture

Keyser is four packages in one Bun workspace. Dependencies point one way: `core` knows nothing about the others,
and `cli` is the only place that wires them together.

```
packages/cli   ──▶  packages/tui    ──▶  packages/core
     │                                        ▲
     └────────────▶  packages/tools  ─────────┘
```

| Package | What it owns | Key files |
| --- | --- | --- |
| `core` | The loop and everything a headless run needs | `agent.ts` (the loop), `providers/` (one file per wire format), `profile.ts` and `profiles/*.json` (per-model behaviour as data), `tools/` (read, write, edit, search, bash), `sandbox.ts`, `checkpoint.ts` (undo), `gate.ts` (the proof check), `compact.ts` (long sessions), `trace.ts` |
| `tools` | Every tool beyond the base five | `web/`, `browser/`, `mcp/`, `lsp/`, `skills.ts`, `jobs.ts`, `task.ts`, `todo.ts`, `ask.ts` |
| `tui` | The full-screen session | `app.ts` (screen and input), `slash.ts` (commands), `approvals.ts`, `toolcard.ts`, `footer.ts`, `welcome.ts`, `host.ts` (the interface `cli` implements) |
| `cli` | The `keyser` command | `main.ts` (dispatch), `commands/` (one file per command), `session/` (opening, saving and resuming), `config/` (settings, MCP lists, trust) |

`core` has a hard budget of 5,000 lines, checked by `bun run budget`. The budget is the design: the loop stays small
enough to read in one sitting, and features that are not the loop live in `tools`, `tui` or `cli`.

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

A profile (`packages/core/profiles/*.json`) says which wire a model family uses, its output limit, tool-output cap,
prices, and the effort levels each model accepts. A provider entry (`packages/core/providers.json`, plus the
user's `~/.keyser/providers.json`) says where to send requests and which key to use. Supporting a new model or
endpoint is normally a JSON change, not a code change. Both files are imported, so they travel inside the
compiled program.

## Where a new thing belongs

| You are adding | Put it in |
| --- | --- |
| A model or an endpoint | `core/profiles/` or `core/providers.json` |
| A tool | `packages/tools/src/`, registered in `cli/src/session/open.ts` |
| A slash command | `tui/src/slash.ts`, with what it needs added to `host.ts` and implemented in `cli/src/commands/chat.ts` |
| A command-line command | A file in `cli/src/commands/`, a `case` in `main.ts`, a line in `usage.ts` |
| A setting | `cli/src/config/settings.ts` and a row in `docs/settings.md` |

## The rig

`rig/` is a separate Python project that runs agents on fixed tasks and scores them. It launches keyser only through
the contract in `rig/CONTRACT.md` (`keyser run` and the trace files), so the two can change independently as long
as the contract holds.
