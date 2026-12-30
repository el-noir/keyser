# cli

The `ah` command. It parses the arguments, builds the agent from [`../core`](../core), and runs it.

| Path | What it holds |
| --- | --- |
| `bin/ah` | The launcher. It finds Bun and starts `src/main.ts` |
| `src/main.ts` | Picks the command. With no command it opens a session, after setup on a first run |
| `src/commands/chat.ts` | The interactive session: `ah`, `ah "message"`, `ah -c`, `ah -r`. Opens `packages/tui` in a terminal, reads line by line otherwise |
| `src/commands/run.ts` | `ah run` and `ah -p`: one task, headless. This is the command the rig measures |
| `src/commands/setup.ts` | `ah setup`: provider, sign-in, default model, test request |
| `src/commands/accounts.ts` | `ah providers`, `ah login`, `ah logout` |
| `src/commands/doctor.ts` | `ah doctor` and `ah models` |
| `src/commands/config.ts` | `ah config` |
| `src/commands/init.ts` | `ah init`: the agent writes `AGENTS.md` |
| `src/session/open.ts` | What `run` and `chat` share: flags, settings, provider, sandbox, agent and trace |
| `src/session/store.ts` | Saved sessions |
| `src/config/` | Settings files and the move from the old home folder |
| `src/input.ts` | Reading typed lines, hidden input, numbered choices |
| `src/models.ts` | Asks a provider which models it serves |
| `src/usage.ts` | The help text |

A new command is a new file in `src/commands/` plus one line in `src/main.ts` and one in `src/usage.ts`.

`ah run` must keep meeting [`rig/CONTRACT.md`](../../rig/CONTRACT.md): it never asks a question, never reads
stdin, and keeps `summary.json` current.
