# core

The agent itself: a small loop, five tools, and per-model behaviour kept in data files.
It is written in TypeScript and runs on [Bun](https://bun.sh).

It covers the loop, the tools, four model wire formats, model profiles, trace recording, and a sandbox that is
on by default. Checkpoints, the completion gate, anchored edits and the context manager come later, each behind
a measured gate on the rig.

## Run it

```sh
bash install.sh                       # fetches Bun if it is missing, installs dependencies
export ANTHROPIC_API_KEY=...          # or save a key once with: bin/ah login anthropic

bin/ah run --model anthropic/claude-opus-5-6 --prompt "Fix the failing test in src/parser"
bin/ah run --model openrouter/deepseek/deepseek-v4-flash --prompt-file task.md --max-turns 50
bin/ah chat --model anthropic/claude-opus-5-6     # interactive
```

`ah run` is headless: it never asks a question and never reads stdin. The streamed reply and tool calls go to
stderr, and the final reply alone goes to stdout. It exits 0 whenever the agent stopped on its own (finished,
hit the turn limit, or was refused), 1 when the harness itself failed, and 2 on bad arguments.
This is the interface in [`rig/CONTRACT.md`](../rig/CONTRACT.md).

`--model` is `<provider>/<model>`. The providers are data, in [`providers.json`](providers.json):

| Provider | Wire format | Key |
| --- | --- | --- |
| `anthropic` | Anthropic Messages (official SDK) | `ANTHROPIC_API_KEY` |
| `openai` | OpenAI-compatible chat completions | `OPENAI_API_KEY` |
| `openai-responses` | OpenAI Responses | `OPENAI_API_KEY` |
| `chatgpt` | OpenAI Responses | ChatGPT sign-in, see below |
| `gemini` | Google Gemini | `GEMINI_API_KEY` |
| `openrouter`, `deepseek`, `groq`, `xai`, `mistral`, `together`, `fireworks`, `cerebras` | OpenAI-compatible | `<NAME>_API_KEY` |
| `ollama`, `lmstudio` | OpenAI-compatible, local | none |

Any model a provider serves can be named. A model without its own profile runs on the generic one.

### Keys

Set the provider's environment variable, or save the key once:

```sh
bin/ah login groq        # reads the key from stdin and saves it in ~/.agent-harness/auth.json, readable only by you
bin/ah providers         # lists providers and whether each has a key
bin/ah logout groq
```

The environment variable wins over a saved key.

### Your own providers

Add any server that speaks one of the wire formats (`anthropic`, `openai`, `responses`, `google`) in `~/.agent-harness/providers.json`:

```json
{ "mylab": { "wire": "openai", "baseUrl": "http://gpu-box:8000/v1", "keyEnv": "MYLAB_KEY" } }
```

Then `--model mylab/qwen-coder`. For a one-off, `--model openai/<name> --base-url http://localhost:8000/v1` also works.

### Sign in with ChatGPT

```sh
bin/ah login chatgpt                      # opens the browser; approve plan usage when asked
bin/ah run --model chatgpt/<model> ...    # model calls are paid from your ChatGPT Plus or Pro plan
bin/ah logout chatgpt
```

This follows OpenAI's published flow for open-source, locally run apps
([docs](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)): a loopback redirect with PKCE, a
client id issued to this install on first sign-in, and rotating refresh tokens kept in
`~/.agent-harness/chatgpt.json`, readable only by you. Usage counts against your plan's own limits, which you can
cap per app in ChatGPT Settings > Usage.

Sign-in with a Claude.ai subscription is not offered. Anthropic's terms do not allow third-party apps to route
requests through Pro or Max credentials, so Claude models need an API key or a cloud provider.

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

## Sandbox

The sandbox is on by default (`--sandbox auto`). It has two layers:

- **File tools.** `write` and `edit` only touch the working directory and the temp directory. Paths are resolved
  through symlinks first. This holds on every system.
- **Commands.** `bash` runs under [bubblewrap](https://github.com/containers/bubblewrap) on Linux or `sandbox-exec`
  on macOS: the whole filesystem is readable, only the working directory, temp and the trace directory are
  writable, and there is no network.

| Flag | Effect |
| --- | --- |
| `--sandbox auto` | Use the command sandbox where it works. Where it does not, say so on stderr and keep the file-tool rule |
| `--sandbox on` | Refuse to run when no command sandbox works |
| `--sandbox off` | No limits. Right for a throwaway container, which is already the sandbox |
| `--allow-net` | Let commands use the network |
| `--allow-write <dir>` | Also allow writes here. Repeatable |

Bubblewrap needs unprivileged user namespaces, which most Docker containers and some CI runners block. `ah`
checks by running a real sandboxed command at startup, not by looking for the binary. The model is told the
sandbox's rules in its system prompt, and the trace's first event records which backend was used.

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
| `src/providers/` | One file per wire format, the streaming HTTP client, and the provider and key registry |
| `providers.json` | The built-in provider list |
| `src/tools/` | `read`, `write`, `edit`, `search`, `bash`, output capping |
| `src/profile.ts`, `profiles/` | Profile loading and the built-in profiles |
| `src/sandbox.ts` | Write rule and command sandbox |
| `src/trace.ts` | `summary.json` and `events.jsonl` |
| `src/prompt.ts` | The system prompt |
| `src/auth/chatgpt.ts` | ChatGPT sign-in, token refresh and sign-out |
| `src/cli.ts` | `ah run`, `ah chat`, `ah login` |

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
real run on each provider is the check that still has to happen. The same holds for ChatGPT sign-in: it is
built from OpenAI's documentation and tested against a stand-in server, and has not yet been used with a real
ChatGPT account.
