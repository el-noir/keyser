# cli

The `ah` command. It parses the arguments, builds the agent from [`../core`](../core), and runs it.

| Path | What it holds |
| --- | --- |
| `bin/ah` | The launcher. It finds Bun and starts `src/main.ts` |
| `src/main.ts` | Picks the command |
| `src/commands/run.ts` | `ah run`: one task, headless. This is the command the rig measures |
| `src/commands/chat.ts` | `ah chat`: a small interactive session |
| `src/commands/accounts.ts` | `ah providers`, `ah login`, `ah logout` |
| `src/session.ts` | What `run` and `chat` share: flags, provider, sandbox, agent and trace |
| `src/usage.ts` | The help text |

A new command is a new file in `src/commands/` plus one line in `src/main.ts` and one in `src/usage.ts`.

`ah run` must keep meeting [`rig/CONTRACT.md`](../../rig/CONTRACT.md): it never asks a question, never reads
stdin, and keeps `summary.json` current.
