import json
from pathlib import Path

import pytest

from harness_rig import report


def write_trial(jobs: Path, job: str, name: str, *, agent: str, model: str, task: str, reward: float,
                tokens: tuple[int, int, int] | None = None, cost: float | None = None,
                seconds: int = 10, error: str | None = None) -> None:
    folder = jobs / job / name
    folder.mkdir(parents=True)
    result = {
        "task_name": task,
        "source": "smoke",
        "config": {"agent": {"name": agent, "model_name": model}},
        "agent_info": {"name": agent},
        "agent_result": {
            "n_input_tokens": tokens[0] if tokens else None,
            "n_cache_tokens": tokens[1] if tokens else None,
            "n_output_tokens": tokens[2] if tokens else None,
            "cost_usd": cost,
        },
        "verifier_result": {"rewards": {"reward": reward}},
        "exception_info": {"exception_type": error} if error else None,
        "agent_execution": {
            "started_at": "2026-01-01T00:00:00.000000Z",
            "finished_at": f"2026-01-01T00:00:{seconds:02d}.000000Z",
        },
    }
    (folder / "result.json").write_text(json.dumps(result))


PRICES = {"p/m": report.Price(input=1.0, output=10.0, cache_read=0.1)}


def test_pass_twice_counts_a_task_only_when_every_attempt_passed(tmp_path):
    for i, reward in enumerate([1, 1]):
        write_trial(tmp_path, "smoke-a", f"t1__{i}", agent="a", model="p/m", task="t1", reward=reward)
    for i, reward in enumerate([1, 0]):
        write_trial(tmp_path, "smoke-a", f"t2__{i}", agent="a", model="p/m", task="t2", reward=reward)
    (row,) = report.summarize(report.load_trials(tmp_path), PRICES)
    assert row.tasks == 2 and row.attempts == 4
    assert row.pass_rate == 0.75
    assert row.pass_all_rate == 0.5


def test_cost_per_success_charges_failed_attempts_to_the_successes(tmp_path):
    # 1M fresh input at $1 + 1M output at $10 = $11 per attempt; two attempts, one pass.
    for i, reward in enumerate([1, 0]):
        write_trial(tmp_path, "smoke-a", f"t__{i}", agent="a", model="p/m", task="t", reward=reward,
                    tokens=(1_000_000, 0, 1_000_000))
    (row,) = report.summarize(report.load_trials(tmp_path), PRICES)
    assert row.total_cost_usd == pytest.approx(22.0)
    assert row.cost_per_success_usd == pytest.approx(22.0)


def test_cached_input_is_priced_at_the_cache_rate(tmp_path):
    write_trial(tmp_path, "smoke-a", "t__0", agent="a", model="p/m", task="t", reward=1,
                tokens=(1_000_000, 1_000_000, 0))
    (trial,) = report.load_trials(tmp_path)
    assert report.trial_cost(trial, PRICES) == pytest.approx(0.1)


def test_an_agents_own_cost_wins_over_the_price_table(tmp_path):
    write_trial(tmp_path, "smoke-a", "t__0", agent="a", model="p/m", task="t", reward=1,
                tokens=(1_000_000, 0, 0), cost=0.5)
    (trial,) = report.load_trials(tmp_path)
    assert report.trial_cost(trial, PRICES) == 0.5


def test_unknown_price_gives_no_cost_and_says_why(tmp_path):
    write_trial(tmp_path, "smoke-a", "t__0", agent="a", model="other/m", task="t", reward=1, tokens=(10, 0, 10))
    (row,) = report.summarize(report.load_trials(tmp_path), PRICES)
    assert row.cost_per_success_usd is None
    assert any("prices.toml" in note for note in row.notes)


def test_agents_are_compared_only_on_tasks_they_all_ran(tmp_path):
    write_trial(tmp_path, "smoke-a", "t1__0", agent="a", model="p/m", task="t1", reward=1)
    write_trial(tmp_path, "smoke-a", "t2__0", agent="a", model="p/m", task="t2", reward=0)
    write_trial(tmp_path, "smoke-b", "t1__0", agent="b", model="p/m", task="t1", reward=1)
    rows = {r.agent: r for r in report.summarize(report.load_trials(tmp_path), PRICES)}
    assert rows["a"].tasks == 1 and rows["a"].pass_rate == 1.0
    assert any("left out" in note for note in rows["a"].notes)
    everything = {r.agent: r for r in report.summarize(report.load_trials(tmp_path), PRICES, common_tasks_only=False)}
    assert everything["a"].tasks == 2 and everything["a"].pass_rate == 0.5


def test_a_harness_error_counts_as_a_failure_and_is_reported(tmp_path):
    write_trial(tmp_path, "smoke-a", "t__0", agent="a", model="p/m", task="t", reward=0, error="AgentTimeoutError")
    (row,) = report.summarize(report.load_trials(tmp_path), PRICES)
    assert row.errors == 1 and row.pass_rate == 0.0
    assert any("harness error" in note for note in row.notes)


def test_single_attempt_runs_are_flagged(tmp_path):
    write_trial(tmp_path, "smoke-a", "t__0", agent="a", model="p/m", task="t", reward=1)
    (row,) = report.summarize(report.load_trials(tmp_path), PRICES)
    assert any("ran once" in note for note in row.notes)


def test_better_pass_twice_sorts_first_then_cheaper(tmp_path):
    write_trial(tmp_path, "smoke-a", "t__0", agent="weak", model="p/m", task="t", reward=0, tokens=(10, 0, 10))
    write_trial(tmp_path, "smoke-b", "t__0", agent="pricey", model="p/m", task="t", reward=1, tokens=(2_000_000, 0, 0))
    write_trial(tmp_path, "smoke-c", "t__0", agent="cheap", model="p/m", task="t", reward=1, tokens=(1_000_000, 0, 0))
    assert [r.agent for r in report.summarize(report.load_trials(tmp_path), PRICES)] == ["cheap", "pricey", "weak"]


def test_unfinished_or_foreign_files_are_ignored(tmp_path):
    folder = tmp_path / "job" / "trial"
    folder.mkdir(parents=True)
    (folder / "result.json").write_text("{not json")
    assert report.load_trials(tmp_path) == []
    assert "No finished trials" in report.to_markdown([])


def test_shipped_price_file_parses():
    prices = report.load_prices(Path(__file__).parent.parent / "prices.toml")
    assert prices["anthropic/claude-opus-5-6"].output == 20.0
