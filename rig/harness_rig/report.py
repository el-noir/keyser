"""Turn Harbor job folders into the numbers the project is judged on.

Headline numbers per agent and model, over the tasks every compared agent ran:

- pass-twice rate: share of tasks where every attempt passed
- pass rate: share of attempts that passed
- cost per success: all money spent, failed attempts included, per passing attempt
- median time: median seconds the agent itself ran
"""

from __future__ import annotations

import json
import statistics
import tomllib
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from datetime import datetime
from pathlib import Path


@dataclass
class Trial:
    agent: str
    model: str
    suite: str
    task: str
    passed: bool
    error: str | None
    input_tokens: int | None
    cache_tokens: int | None
    output_tokens: int | None
    cost_usd: float | None
    seconds: float | None
    job: str


@dataclass
class Price:
    """Dollars per million tokens."""

    input: float
    output: float
    cache_read: float | None = None


@dataclass
class Row:
    agent: str
    model: str
    tasks: int
    attempts: int
    min_attempts_per_task: int
    pass_all_rate: float
    pass_rate: float
    passes: int
    errors: int
    total_cost_usd: float | None
    cost_per_success_usd: float | None
    median_seconds: float | None
    mean_input_tokens: float | None
    mean_output_tokens: float | None
    notes: list[str] = field(default_factory=list)


def _seconds(span: dict | None) -> float | None:
    if not span or not span.get("started_at") or not span.get("finished_at"):
        return None
    start = datetime.fromisoformat(span["started_at"].replace("Z", "+00:00"))
    end = datetime.fromisoformat(span["finished_at"].replace("Z", "+00:00"))
    return (end - start).total_seconds()


def load_trial(path: Path) -> Trial | None:
    """Read one trial's result.json. None when the file is not a finished trial."""
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or "task_name" not in data or "agent_info" not in data:
        return None
    config = (data.get("config") or {}).get("agent") or {}
    info = data.get("agent_info") or {}
    result = data.get("agent_result") or {}
    rewards = (data.get("verifier_result") or {}).get("rewards") or {}
    exception = data.get("exception_info")
    error = None
    if exception:
        error = exception.get("exception_type") if isinstance(exception, dict) else str(exception)
    return Trial(
        agent=info.get("name") or config.get("name") or config.get("import_path") or "unknown",
        model=config.get("model_name") or "none",
        suite=data.get("source") or "unknown",
        task=data["task_name"],
        passed=float(rewards.get("reward") or 0) >= 1.0,
        error=error,
        input_tokens=result.get("n_input_tokens"),
        cache_tokens=result.get("n_cache_tokens"),
        output_tokens=result.get("n_output_tokens"),
        cost_usd=result.get("cost_usd"),
        seconds=_seconds(data.get("agent_execution")),
        job=path.parent.parent.name,
    )


def load_trials(jobs_dir: Path) -> list[Trial]:
    trials = []
    for path in sorted(jobs_dir.glob("*/*/result.json")):
        trial = load_trial(path)
        if trial is not None:
            trials.append(trial)
    return trials


def load_prices(path: Path) -> dict[str, Price]:
    if not path.is_file():
        return {}
    raw = tomllib.loads(path.read_text()).get("models", {})
    return {name: Price(**values) for name, values in raw.items()}


def trial_cost(trial: Trial, prices: dict[str, Price]) -> float | None:
    """The agent's own cost when it reported one, otherwise tokens times list price."""
    if trial.cost_usd is not None:
        return trial.cost_usd
    price = prices.get(trial.model)
    if price is None or trial.input_tokens is None or trial.output_tokens is None:
        return None
    cached = trial.cache_tokens or 0
    fresh = max(trial.input_tokens - cached, 0)
    cache_price = price.cache_read if price.cache_read is not None else price.input
    return (fresh * price.input + cached * cache_price + trial.output_tokens * price.output) / 1e6


def summarize(trials: list[Trial], prices: dict[str, Price], common_tasks_only: bool = True) -> list[Row]:
    groups: dict[tuple[str, str], list[Trial]] = defaultdict(list)
    for trial in trials:
        groups[(trial.agent, trial.model)].append(trial)

    shared: set[str] | None = None
    if common_tasks_only and len(groups) > 1:
        task_sets = [{t.task for t in group} for group in groups.values()]
        shared = set.intersection(*task_sets)

    rows = []
    for (agent, model), group in sorted(groups.items()):
        notes = []
        if shared is not None:
            dropped = {t.task for t in group} - shared
            if dropped:
                notes.append(f"{len(dropped)} task(s) left out because another agent did not run them")
            group = [t for t in group if t.task in shared]
        if not group:
            continue
        by_task: dict[str, list[Trial]] = defaultdict(list)
        for trial in group:
            by_task[trial.task].append(trial)
        min_attempts = min(len(v) for v in by_task.values())
        if min_attempts < 2:
            notes.append("some tasks ran once, so the pass-twice rate is only a pass rate")
        passes = sum(t.passed for t in group)
        errors = sum(t.error is not None for t in group)
        if errors:
            notes.append(f"{errors} attempt(s) ended in a harness error and count as failures")

        costs = [trial_cost(t, prices) for t in group]
        if any(c is None for c in costs):
            total_cost = None
            notes.append("cost unknown: add this model to prices.toml")
        else:
            total_cost = sum(costs)
        seconds = [t.seconds for t in group if t.seconds is not None]
        inputs = [t.input_tokens for t in group if t.input_tokens is not None]
        outputs = [t.output_tokens for t in group if t.output_tokens is not None]
        rows.append(
            Row(
                agent=agent,
                model=model,
                tasks=len(by_task),
                attempts=len(group),
                min_attempts_per_task=min_attempts,
                pass_all_rate=sum(all(t.passed for t in v) for v in by_task.values()) / len(by_task),
                pass_rate=passes / len(group),
                passes=passes,
                errors=errors,
                total_cost_usd=total_cost,
                cost_per_success_usd=(total_cost / passes) if total_cost is not None and passes else None,
                median_seconds=statistics.median(seconds) if seconds else None,
                mean_input_tokens=statistics.fmean(inputs) if inputs else None,
                mean_output_tokens=statistics.fmean(outputs) if outputs else None,
                notes=notes,
            )
        )
    rows.sort(key=lambda r: (-r.pass_all_rate, r.cost_per_success_usd if r.cost_per_success_usd is not None else float("inf")))
    return rows


def _fmt(value: float | None, pattern: str) -> str:
    return pattern.format(value) if value is not None else "n/a"


def to_markdown(rows: list[Row]) -> str:
    if not rows:
        return "No finished trials found.\n"
    lines = [
        "| Agent | Model | Tasks | Attempts | Pass twice | Pass rate | Cost per success | Median time | Mean input tokens |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for r in rows:
        lines.append(
            f"| {r.agent} | {r.model} | {r.tasks} | {r.attempts} | {r.pass_all_rate:.1%} | {r.pass_rate:.1%} | "
            f"{_fmt(r.cost_per_success_usd, '${:.4f}')} | {_fmt(r.median_seconds, '{:.1f} s')} | "
            f"{_fmt(r.mean_input_tokens, '{:,.0f}')} |"
        )
    notes = [f"- {r.agent} on {r.model}: {note}" for r in rows for note in r.notes]
    if notes:
        lines += ["", "Notes:", *notes]
    return "\n".join(lines) + "\n"


def to_json(rows: list[Row]) -> str:
    return json.dumps([asdict(r) for r in rows], indent=2)
