# The measuring rig

Runs several coding agents on the same tasks with the same model, then reports
the numbers that decide whether one agent is better than another:

| Number | Meaning |
| --- | --- |
| Pass twice | Share of tasks where every attempt passed. The headline. |
| Pass rate | Share of attempts that passed. |
| Cost per success | All money spent, failed attempts included, divided by passing attempts. |
| Median time | Median seconds the agent itself ran, install and grading excluded. |

It is a thin layer over [Harbor](https://harborframework.com), the runner
Terminal-Bench uses. Each attempt gets a fresh container; a verifier inside the
task, not the agent, decides pass or fail.

## Setup

Needs Docker and [uv](https://docs.astral.sh/uv/).

```sh
cd rig
uv sync
uv run pytest          # 24 tests; the Docker ones skip if Docker is not running
```

## Running

```sh
# Prove the rig works. No model or key needed.
uv run rig run --suite smoke --agents oracle,nop --model none/none

# Compare agents on one model. Keys come from your environment.
export ANTHROPIC_API_KEY=...
uv run rig run --suite terminal-bench --agents pi,omp,claude-code,codex --model anthropic/claude-haiku-5-5 --limit 10

# Score everything that has run.
uv run rig report --suite terminal-bench
```

`rig run` starts one Harbor job per agent with identical tasks, attempts and
model. Useful flags: `-k` attempts per task (default 2), `-n` trials at once,
`--task` a name glob, `--limit` a task cap, `--dry-run` to print the commands.
Anything after `--` goes to `harbor run` unchanged.

`rig report` compares agents only on tasks every one of them ran, and says so
when it drops any. `--all-tasks` turns that off.

## Agents

| Name | Where it comes from |
| --- | --- |
| `pi`, `claude-code`, `codex`, and the rest of `harbor agent list` | Harbor's built-in adapters |
| `omp` | `harness_rig/agents/omp_agent.py`, installs the published omp package |
| `core` | `harness_rig/agents/core_agent.py`, installs the agent in `../packages` from this repo |
| `oracle`, `nop` | Harbor built-ins: the known solution, and doing nothing. Use them to check a task. |

The core agent must meet [CONTRACT.md](CONTRACT.md).

## Suites

Defined in [suites.toml](suites.toml).

| Suite | Use |
| --- | --- |
| `smoke` | Checks the rig. Says nothing about an agent. |
| `terminal-bench` | Public benchmark. Good for tuning. |
| `private` | Held-out tasks from your own repositories. The one that counts. See [tasks/private/README.md](tasks/private/README.md). |

Confirm public dataset names with `uv run harbor datasets list` before a long run.

## Cost

Agents that report their own dollar cost are taken at their word. For the rest,
the rig multiplies tokens by the prices in [prices.toml](prices.toml). A model
missing from that file shows cost as `n/a`. Check the prices before quoting a
cost figure.

## What has and has not been verified

- Verified in Docker: the smoke suite, the core adapter driven by the stand-in
  in `tests/fake_core`, and the report built from real Harbor output.
- Not yet verified: a full run of `pi`, `omp`, `claude-code` or `codex`. Those
  need model keys and a container with internet access. The omp adapter's
  install step has not completed anywhere yet.
