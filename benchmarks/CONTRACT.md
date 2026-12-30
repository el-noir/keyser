# What an agent must do to be measured

The rig runs every agent the same way: inside a fresh task container, with one
instruction, no human present. Built-in baselines (Pi, Claude Code, Codex) use
Harbor's own adapters. The agent in `packages/` is launched by
`benchmarks/harness_rig/agents/core_agent.py`, and it must meet this contract.

## 1. Install

The rig copies the agent's source into the container at `/opt/agent-harness`:
the repository's `package.json`, `bun.lock`, `packages/`, `scripts/`, `profiles/` and `themes/`, without
`node_modules` or a local Bun. The rig itself, the docs and the git history are
not copied. It then runs, as the container's default user:

```sh
bash /opt/agent-harness/scripts/install-from-source.sh
```

After it exits 0, `/opt/agent-harness/packages/cli/bin/keyser` must be executable.

- The container is a task image, often a bare Debian or Ubuntu. Assume only
  `bash`, `curl` and `tar`. The rig installs `bash` and `curl` first when the
  image lacks them. The install script must fetch anything else (for example Bun).
- It must not need a private repository, a login or a prompt.
- It should finish in under 5 minutes. Install time is recorded separately and
  does not count against the agent.

## 2. Run

```sh
/opt/agent-harness/packages/cli/bin/keyser run \
  --prompt-file <path> \
  --model <provider>/<model> \
  --trace-dir <dir> \
  [--max-turns <n>]
```

- The working directory is the task's working directory. The agent works there.
- `--prompt-file` holds the full task instruction as UTF-8 text.
- `--model` is `provider/model`, for example `anthropic/claude-opus-5-6` or
  `openai/gpt-5.6`.
- The run is headless. Never ask a question, never wait for approval, never
  read stdin.
- Exit 0 when the agent stopped on its own, whether or not it thinks it
  succeeded. Exit non-zero only when the harness itself failed (bad arguments,
  no credentials, provider unreachable after retries).
- The rig enforces the task's time limit from outside and kills the process.
  Write the trace as you go so a killed run still leaves usage behind.

## 3. Credentials

The rig forwards these environment variables when they are set on the host:

`ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`,
`OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`

Nothing else is passed in.

## 4. Trace

Write `<trace-dir>/summary.json`, and rewrite it after every model call:

```json
{
  "model": "anthropic/claude-opus-5-6",
  "stop": "done",
  "turns": 12,
  "input_tokens": 48211,
  "output_tokens": 3920,
  "cache_read_tokens": 39004,
  "cache_write_tokens": 6100,
  "cost_usd": 0.0412,
  "duration_ms": 91234
}
```

| Field | Meaning |
| --- | --- |
| `stop` | `done`, `max_turns`, `refusal` or `error`. While running, `running` |
| `turns` | Model calls made so far |
| `input_tokens` | All input tokens, cached ones included |
| `cache_read_tokens` | The part of `input_tokens` served from cache |
| `cache_write_tokens` | Tokens written to the cache |
| `cost_usd` | Dollar cost if the agent knows the price, otherwise `null` |

`cost_usd: null` is fine. The rig then prices the tokens itself from
`benchmarks/prices.toml`.

Anything else in `<trace-dir>` is kept with the trial for later reading. An
`events.jsonl` with one line per model call and tool call is recommended,
because the harness lab will read it.

## 5. What is scored

The agent's own claim of success is ignored. After the process exits, the
task's verifier runs in the same container and writes a reward of 1 or 0.
Each task runs at least twice, and the headline number counts a task only when
every attempt passed.

## Checking an agent against this contract

`benchmarks/tests/fake_core/` is a tiny stand-in that follows the contract without a
model. This runs it through the real adapter in Docker:

```sh
cd rig && uv run rig run --suite smoke --agents core --agent-dir tests/fake_core --model fake/none -k 2
```
