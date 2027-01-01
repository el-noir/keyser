# core

The engine: a small loop, five tools, and per-model behaviour kept in data files. Tools beyond those five, such as
web search and background jobs, live in [`../tools`](../tools) and are named in the same profiles. It is written in TypeScript and
runs on [Bun](https://bun.sh). It has no terminal code. The `keyser` command that drives it lives in
[`../cli`](../cli), and the rig measures the two together through [`benchmarks/CONTRACT.md`](../../benchmarks/CONTRACT.md).

It covers the loop, the tools, four model wire formats, model profiles, trace recording, and a sandbox that is
on by default. Anchored edits and the context manager come later, each behind
a measured gate on the rig.

Using the agent is covered in [`docs/`](../../docs/guides/quickstart.md).

## What is in the trace

Every run writes a trace directory (`--trace-dir`, default `~/.keyser/traces/<time>`):

- `summary.json` is rewritten after every model call, so a run killed from outside still leaves its token
  counts. `stop` is `running`, `done`, `max_turns`, `max_cost`, `refusal`, `aborted` or `error`.
- `events.jsonl` has one line per event: the session's system prompt and tool definitions, each user message,
  each model call with its usage, stop reason, text and tool calls, and each tool result in full. A `retry` event
  says that an answer was lost: why, which try it was, how long the wait was and how much shown text was taken back.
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
- **A lost answer is asked for again.** A provider's `complete()` makes one request. When it fails, `src/loop/ask.ts`
  decides from the kind of trouble (`src/providers/errors.ts`) whether and when to ask again. The half answer is
  dropped, `onRetry` tells the screen how much text to take back, and `patienceSeconds` sets how long to keep trying.
- **Errors are written for the model.** A failed edit says whether the text differs in whitespace or where its
  first line was found. A timeout says how to raise it.
- **Steering.** `agent.steer(text)` queues a message that is delivered before the next model call.

## Completion gate

Pass a `CompletionGate` (`src/gate.ts`) to the `Agent` and the model's "I am done" is checked before it is accepted.

- With a `check` command (the project's tests, say), that command must pass. If it fails, its output goes back to
  the model and the run continues. It is skipped when nothing changed since it last passed.
- Without one, the gate goes by what the run did: files changed with nothing run afterwards, or a last command
  that failed. Commands that only look (`ls`, `cat`, `git diff`) do not count as verifying. Each complaint is
  made once, and the model may answer that it cannot verify, and why.

A run is sent back at most `maxPushbacks` times (default 3). If the gate is still unsatisfied the run ends as
`done` with `unverified` set on the result and in the trace's `end` event, so nothing loops and nothing is hidden.
Runs that change nothing cost no extra model call. `onGate` reports "checking" and each verdict for a screen.

## Checkpoints

Pass a `CheckpointStore` (`src/checkpoint.ts`) to the `Agent` and every file is saved just before the `write` or
`edit` tool changes it. Each model turn that changes files is one checkpoint. `agent.undo()` restores the newest
one: changed files go back to how they were when that turn began, files the turn created are deleted, and the
model is told on its next call. Call it again to step further back.

Changes made by `bash` commands are not tracked, because only the file tools know what they are about to touch.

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
| `src/providers/` | One file per wire format, the streaming HTTP client, what each failure means, and the provider and key registry |
| `providers.json` | The built-in provider list |
| `src/tools/` | `read`, `write`, `edit`, `search`, `bash`, output capping |
| `src/profile.ts`, `profiles/` | Profile loading and the built-in profiles |
| `src/sandbox.ts` | Write rule and command sandbox |
| `src/trace.ts` | `summary.json` and `events.jsonl` |
| `src/prompt.ts` | The system prompt |
| `src/auth/chatgpt.ts` | ChatGPT sign-in, token refresh and sign-out |

Other packages import these files as `@agent-harness/core/<file>.ts`.

## Develop

From the repository root:

```sh
bun install
bun run check     # type check, tests, line budget
```

The tests need no API key: they run the providers against local fake servers and the loop against a scripted
model. `scripts/line-budget.ts` fails the build when `packages/core/src` passes 5,000 lines.

## Not verified yet

No run against a real model has been made, because no API key was available where this was built. The wire
formats are tested against local servers that replay each provider's documented stream shape, so the first
real run on each provider is the check that still has to happen. The same holds for ChatGPT sign-in: it is
built from OpenAI's documentation and tested against a stand-in server, and has not yet been used with a real
ChatGPT account.
