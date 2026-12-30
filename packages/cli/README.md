# cli

The `keyser` command. It parses the arguments, builds the agent from [`../core`](../core), and runs it.

| Path | What it holds |
| --- | --- |
| `bin/keyser` | The launcher. It finds Bun and starts `src/main.ts` |
| `src/main.ts` | Picks the command. With no command it opens a session, after setup on a first run |
| `src/commands/chat.ts` | The interactive session: `keyser`, `keyser "message"`, `keyser -c`, `keyser -r`. Opens `packages/tui` in a terminal, reads line by line otherwise |
| `src/commands/run.ts` | `keyser run` and `keyser -p`: one task, headless. This is the command the rig measures |
| `src/commands/setup.ts` | `keyser setup`: provider, sign-in, default model, test request |
| `src/commands/accounts.ts` | `keyser providers`, `keyser login`, `keyser logout` |
| `src/commands/doctor.ts` | `keyser doctor` and `keyser models` |
| `src/commands/config.ts` | `keyser config` |
| `src/commands/init.ts` | `keyser init`: the agent writes `AGENTS.md` |
| `src/session/open.ts` | What `run` and `chat` share: flags, settings, provider, sandbox, agent and trace |
| `src/session/store.ts` | Saved sessions |
| `src/config/` | Settings files and the move from the old home folder |
| `src/io/input.ts` | Reading typed lines, hidden input, numbered choices |
| `src/providers/models.ts` | Asks a provider which models it serves |
| `src/io/usage.ts` | The help text |
| `src/providers/claudecode.ts` | Running the installed Claude Code as the engine |
| `src/proof/` | The proof receipt and the session replay |
| `src/commands/onboard.ts` | First-time setup in a terminal |

A new command is a new file in `src/commands/` plus one line in `src/main.ts` and one in `src/io/usage.ts`.

`keyser run` must keep meeting [`benchmarks/CONTRACT.md`](../../benchmarks/CONTRACT.md): it never asks a question, never reads
stdin, and keeps `summary.json` current.
