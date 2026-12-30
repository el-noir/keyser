# core

The agent itself: a small loop, five tools, and per-model behaviour kept in data files.
It is written in TypeScript and runs on [Bun](https://bun.sh).

This is the first version. It covers the loop, the tools, three model wire formats, model profiles, and trace
recording. The sandbox, the completion gate, anchored edits and the context manager come later, each behind a
measured gate on the rig.

## Run it

```sh
bash install.sh                       # fetches Bun if it is missing, installs dependencies
export ANTHROPIC_API_KEY=...          # or OPENAI_API_KEY, OPENROUTER_API_KEY, DEEPSEEK_API_KEY, GEMINI_API_KEY

bin/ah run --model anthropic/claude-opus-5-6 --prompt "Fix the failing test in src/parser"
bin/ah run --model openrouter/deepseek/deepseek-v4-flash --prompt-file task.md --max-turns 50
bin/ah chat --model anthropic/claude-opus-5-6     # interactive
```

`ah run` is headless: it never asks a question and never reads stdin. The streamed reply and tool calls go to
stderr, and the final reply alone goes to stdout. It exits 0 whenever the agent stopped on its own (finished,
hit the turn limit, or was refused), 1 when the harness itself failed, and 2 on bad arguments.
This is the interface in [`rig/CONTRACT.md`](../rig/CONTRACT.md).

`--model` is `<provider>/<model>`:

| Provider | Wire format | Key |
| --- | --- | --- |
| `anthropic` | Anthropic Messages (official SDK) | `ANTHROPIC_API_KEY` |
| `openai` | OpenAI-compatible chat completions | `OPENAI_API_KEY`, optional `OPENAI_BASE_URL` |
| `openrouter` | OpenAI-compatible | `OPENROUTER_API_KEY` |
| `deepseek` | OpenAI-compatible | `DEEPSEEK_API_KEY` |
| `gemini` | Google Gemini | `GEMINI_API_KEY` |

For a local server such as vLLM or Ollama, use `--model openai/<name> --base-url http://localhost:8000/v1`.

## What is in the trace

Every run writes a trace directory (`--trace-dir`, default `~/.agent-harness/traces/<time>`):

- `summary.json` is rewritten after every model call, so a run killed from outside still leaves its token
  counts. `stop` is `running`, `done`, `max_turns`, `max_cost`, `refusal`, `aborted` or `error`.
- `events.jsonl` has one line per event: the session's system prompt and tool definitions, each user message,
  each model call with its usage, stop reason, text and tool calls, and each tool result in full.
- `outputs/` holds tool output that was too large to enter the conversation.

## How it behaves

- **The prefix is fixed.** The system prompt and tool definitions are built once and never rewritten, and the
  conversation is append-only, so the provider's prompt cache hits on every call. A test holds the prompt plus
  tool definitions under about 2,000 tokens.
- **Every command has a timeout.** `bash` runs with no stdin, in its own process group, and is killed with
  everything it started when the timeout passes. A background process that keeps the pipes open does not hold
  the turn.
- **Tool output is capped.** A result over the profile's cap keeps its head and tail, and the full text goes to
  a file the model can read or search.
- **Read-only tools run in parallel.** `read` and `search` calls in one turn run together. `write`, `edit` and
  `bash` run one at a time, in order.
- **Cut-off turns resume.** When a reply hits the output limit, tool calls in it are not run, and the model is
  told to continue or to send the call again.
- **Errors are written for the model.** A failed edit says whether the text differs in whitespace or where its
  first line was found. A timeout says how to raise it.
- **Steering.** `agent.steer(text)` queues a message that is delivered before the next model call.

## Model profiles

`profiles/*.json` hold everything that differs by model family: which tools are sent, the output cap, the bash
timeout, reasoning effort, prices, and provider-specific switches. The code never checks a model by name. The
profile whose `match` pattern is most specific wins, and `--profile file.json` overrides the choice. The rig's
harness lab is meant to write these files from measurements.

Claude profiles turn on adaptive thinking, prompt caching, and the server-side refusal fallback. Set
`anthropic.fallbacks` to `false` in a profile to turn the fallback off.

## Layout

| Path | What it holds |
| --- | --- |
| `src/agent.ts` | The loop |
| `src/providers/` | One file per wire format, plus the streaming HTTP client |
| `src/tools/` | `read`, `write`, `edit`, `search`, `bash`, output capping |
| `src/profile.ts`, `profiles/` | Profile loading and the built-in profiles |
| `src/trace.ts` | `summary.json` and `events.jsonl` |
| `src/prompt.ts` | The system prompt |
| `src/cli.ts` | `ah run` and `ah chat` |

## Develop

```sh
bun install
bun run check     # type check, tests, line budget
```

The tests need no API key: they run the providers against local fake servers and the loop against a scripted
model. `scripts/line-budget.ts` fails the build when `src/` passes 5,000 lines.

## Not verified yet

No run against a real model has been made, because no API key was available where this was built. The wire
formats are tested against local servers that replay each provider's documented stream shape, so the first
real run on each provider is the check that still has to happen.
