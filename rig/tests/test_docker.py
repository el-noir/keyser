"""Runs real Harbor trials in Docker. Skipped when no Docker daemon is reachable."""

import shutil
import subprocess
from pathlib import Path

import pytest

from harness_rig import cli, report

RIG = Path(__file__).parent.parent


def docker_ready() -> bool:
    if not shutil.which("docker"):
        return False
    return subprocess.run(["docker", "info"], capture_output=True).returncode == 0


pytestmark = [pytest.mark.docker, pytest.mark.skipif(not docker_ready(), reason="no Docker daemon")]


def run(tmp_path: Path, agents: str, model: str) -> None:
    code = cli.main(["run", "--suite", "smoke", "--agents", agents, "--model", model, "-k", "2",
                     "--agent-dir", str(RIG / "tests" / "fake_core"), "--jobs-dir", str(tmp_path), "--", "-q"])
    assert code == 0


def test_smoke_suite_separates_a_solver_from_a_non_solver(tmp_path):
    run(tmp_path, "oracle,nop,core", "fake/none")
    run(tmp_path, "core", "fake/fails")
    rows = {(r.agent, r.model): r for r in report.summarize(report.load_trials(tmp_path), {})}
    assert rows[("oracle", "fake/none")].pass_all_rate == 1.0
    assert rows[("nop", "fake/none")].pass_all_rate == 0.0
    assert rows[("core", "fake/none")].pass_all_rate == 1.0
    assert rows[("core", "fake/fails")].pass_all_rate == 0.0
    # The contract's summary.json reached the report through the adapter.
    assert rows[("core", "fake/none")].mean_input_tokens == 1200
    assert rows[("core", "fake/none")].errors == 0
