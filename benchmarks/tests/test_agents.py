import json
from pathlib import Path

import pytest
from harbor.models.agent.context import AgentContext

from harness_rig import cli
from harness_rig.agents import core_agent, omp_agent

RIG = Path(__file__).parent.parent


def test_core_summary_fills_harbor_result(tmp_path):
    (tmp_path / "summary.json").write_text(json.dumps({
        "model": "p/m", "stop": "max_turns", "turns": 7, "input_tokens": 900, "output_tokens": 80,
        "cache_read_tokens": 600, "cache_write_tokens": 300, "cost_usd": None, "duration_ms": 1234,
    }))
    context = AgentContext()
    core_agent.apply_summary(core_agent.read_summary(tmp_path), context)
    assert (context.n_input_tokens, context.n_cache_tokens, context.n_output_tokens) == (900, 600, 80)
    assert context.cost_usd is None
    assert context.metadata["stop"] == "max_turns" and context.metadata["turns"] == 7


@pytest.mark.parametrize("content", [None, "{broken", "[1, 2]"])
def test_missing_or_broken_summary_leaves_result_empty(tmp_path, content):
    if content is not None:
        (tmp_path / "summary.json").write_text(content)
    context = AgentContext()
    core_agent.apply_summary(core_agent.read_summary(tmp_path), context)
    assert context.is_empty()


def test_only_listed_variables_are_forwarded(monkeypatch):
    for name in core_agent.FORWARDED_ENV:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "k")
    monkeypatch.setenv("OPENAI_API_KEY", "  ")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "never")
    assert core_agent.forwarded_env() == {"ANTHROPIC_API_KEY": "k"}


def test_core_agent_rejects_a_folder_without_install_script(tmp_path):
    with pytest.raises(ValueError, match="install-from-source.sh"):
        core_agent.CoreAgent(logs_dir=tmp_path, model_name="p/m", agent_dir=str(tmp_path))


def test_only_the_agent_parts_are_staged_and_build_output_is_left_out(tmp_path):
    repo = tmp_path / "repo"
    for path in ("packages/cli/bin/keyser", "packages/core/node_modules/x/index.js", "scripts/install-from-source.sh",
                 "package.json", "benchmarks/secret.txt", ".bun/bin/bun"):
        (repo / path).parent.mkdir(parents=True, exist_ok=True)
        (repo / path).write_text("x")
    staged = core_agent.stage_agent(repo, tmp_path / "staged")
    found = sorted(str(p.relative_to(staged)) for p in staged.rglob("*") if p.is_file())
    assert found == ["package.json", "packages/cli/bin/keyser", "scripts/install-from-source.sh"]


def test_omp_usage_sums_assistant_turns_only(tmp_path):
    log = tmp_path / "omp.jsonl"
    lines = [
        "plain diagnostic text",
        json.dumps({"type": "message_end", "message": {"role": "user", "usage": {"input": 999}}}),
        json.dumps({"type": "message_update", "message": {"role": "assistant", "usage": {"input": 999}}}),
        json.dumps({"type": "message_end", "message": {"role": "assistant", "usage": {
            "input": 100, "output": 20, "cacheRead": 50, "cacheWrite": 10, "cost": {"total": 0.01}}}}),
        json.dumps({"type": "message_end", "message": {"role": "assistant", "usage": {
            "input": 5, "output": 1, "cacheRead": 200, "cost": {"total": 0.02}}}}),
        "{truncated",
    ]
    log.write_text("\n".join(lines))
    usage = omp_agent.sum_usage(log)
    assert usage == {"input": 105, "output": 21, "cache_read": 250, "cache_write": 10,
                     "cost": pytest.approx(0.03), "turns": 2}


def test_omp_usage_is_none_without_assistant_turns(tmp_path):
    assert omp_agent.sum_usage(tmp_path / "missing.jsonl") is None
    (tmp_path / "empty.jsonl").write_text("nothing here\n")
    assert omp_agent.sum_usage(tmp_path / "empty.jsonl") is None


def command_for(agent: str, suite: dict, **overrides) -> list[str]:
    options = dict(suite_name="s", suite=suite, agent=agent, model="p/m", attempts=2, jobs_dir=Path("jobs"),
                   stamp="x", agent_dir=RIG / "tests" / "fake_core", concurrent=1, tasks=[], limit=None, extra=[])
    options.update(overrides)
    return cli.build_command(**options)


def test_builtin_agents_pass_through_and_custom_ones_use_import_paths():
    assert "pi" in command_for("pi", {"path": "tasks/smoke"})
    omp = command_for("omp", {"path": "tasks/smoke"})
    assert "harness_rig.agents.omp_agent:OmpAgent" in omp
    core = command_for("core", {"path": "tasks/smoke"})
    assert any(part.startswith("agent_dir=") and part.endswith("fake_core") for part in core)


def test_every_agent_gets_the_same_model_attempts_and_tasks():
    a = command_for("pi", {"dataset": "d@1"}, tasks=["x*"], limit=5)
    b = command_for("codex", {"dataset": "d@1"}, tasks=["x*"], limit=5)
    strip = lambda c: [p for p in c if p not in ("pi", "codex") and "s-pi-" not in p and "s-codex-" not in p]
    assert strip(a) == strip(b)
    assert a[a.index("--dataset") + 1] == "d@1" and a[a.index("-k") + 1] == "2"


def test_core_without_a_folder_and_empty_suites_fail_loudly():
    with pytest.raises(SystemExit):
        command_for("core", {"path": "tasks/smoke"}, agent_dir=None)
    with pytest.raises(SystemExit):
        command_for("pi", {})


def test_shipped_suites_parse_and_local_ones_exist():
    suites = cli.load_suites(RIG / "suites.toml")
    assert {"smoke", "private", "terminal-bench"} <= set(suites)
    for suite in suites.values():
        if "path" in suite:
            assert (RIG / suite["path"]).is_dir()
