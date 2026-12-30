"""Harbor adapter for the core agent. The contract it enforces is benchmarks/CONTRACT.md."""

from __future__ import annotations

import json
import os
import shlex
import shutil
import tempfile
from pathlib import Path
from typing import override

from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

REMOTE_ROOT = "/opt/agent-harness"
REMOTE_INSTALL = f"{REMOTE_ROOT}/scripts/install-from-source.sh"
REMOTE_AH = f"{REMOTE_ROOT}/packages/cli/bin/keyser"
# What the agent needs from the repository. Everything else (the rig, docs, git history) stays out of the container.
AGENT_PARTS = ("package.json", "bun.lock", "packages", "scripts", "profiles", "themes")
# Local build output that must not be copied: the container installs its own.
SKIPPED = shutil.ignore_patterns("node_modules", ".bun", "__pycache__")
REMOTE_PROMPT = "/tmp/agent-harness-prompt.md"
TRACE_SUBDIR = "keyser"

# The only host variables that reach the container. See CONTRACT.md section 3.
FORWARDED_ENV = (
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_BASE_URL",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "OPENROUTER_API_KEY",
    "GEMINI_API_KEY",
    "DEEPSEEK_API_KEY",
)


def forwarded_env() -> dict[str, str]:
    return {k: v for k in FORWARDED_ENV if (v := os.environ.get(k, "").strip())}


def read_summary(trace_dir: Path) -> dict | None:
    """Return the agent's summary.json, or None when it is missing or unreadable."""
    try:
        data = json.loads((trace_dir / "summary.json").read_text())
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def apply_summary(summary: dict | None, context: AgentContext) -> None:
    """Copy token and cost totals from a contract summary into Harbor's result."""
    if summary is None:
        return

    def count(key: str) -> int | None:
        value = summary.get(key)
        return int(value) if isinstance(value, (int, float)) else None

    context.n_input_tokens = count("input_tokens")
    context.n_output_tokens = count("output_tokens")
    context.n_cache_tokens = count("cache_read_tokens")
    cost = summary.get("cost_usd")
    context.cost_usd = float(cost) if isinstance(cost, (int, float)) else None
    context.metadata = {
        "stop": summary.get("stop"),
        "turns": summary.get("turns"),
        "cache_write_tokens": count("cache_write_tokens"),
        "agent_duration_ms": summary.get("duration_ms"),
    }


def stage_agent(agent_dir: Path, target: Path) -> Path:
    """Copy the parts of the repository the agent needs into `target`, without local build output."""
    target.mkdir(parents=True)
    for name in AGENT_PARTS:
        source = agent_dir / name
        if source.is_dir():
            shutil.copytree(source, target / name, ignore=SKIPPED)
        elif source.is_file():
            shutil.copy2(source, target / name)
    return target


class CoreAgent(BaseInstalledAgent):
    """Runs the agent from this repository (`packages/`) inside the task container."""

    def __init__(self, *args, agent_dir: str | None = None, max_turns: int | None = None, **kwargs):
        super().__init__(*args, **kwargs)
        chosen = agent_dir or os.environ.get("RIG_AGENT_DIR")
        if not chosen:
            raise ValueError("CoreAgent needs agent_dir (or RIG_AGENT_DIR): the repository root to install from")
        self._agent_dir = Path(chosen).resolve()
        if not (self._agent_dir / "scripts" / "install-from-source.sh").is_file():
            raise ValueError(
                f"{self._agent_dir} has no scripts/install-from-source.sh, so it does not meet benchmarks/CONTRACT.md"
            )
        self._max_turns = max_turns

    @staticmethod
    @override
    def name() -> str:
        return "core"

    @override
    def get_version_command(self) -> str | None:
        return f"{REMOTE_AH} --version"

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        # The contract promises bash and curl. Bare task images often lack curl.
        # A failure here is not fatal: the install script fails by itself if it needs them.
        try:
            await self.ensure_system_dependencies(environment, ("bash", "curl"))
        except Exception as exc:  # no package manager, or no network
            self.logger.warning(f"could not install bash and curl for the core agent: {exc}")
        await self.exec_as_root(
            environment,
            command=f"mkdir -p {REMOTE_ROOT} && chmod -R a+rwX {REMOTE_ROOT}",
        )
        with tempfile.TemporaryDirectory() as staging:
            await environment.upload_dir(stage_agent(self._agent_dir, Path(staging) / "agent"), REMOTE_ROOT)
        await self.exec_as_root(environment, command=f"chmod -R a+rwX {REMOTE_ROOT}")
        await self.exec_as_agent(
            environment,
            command=f"bash {REMOTE_INSTALL} && test -x {REMOTE_AH}",
            timeout_sec=600,
        )

    @override
    @with_prompt_template
    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        if not self.model_name:
            raise ValueError("Pass a model as provider/model")
        prompt = self.logs_dir / "prompt.md"
        prompt.write_text(instruction)
        await environment.upload_file(prompt, REMOTE_PROMPT)

        trace_dir = f"{self.environment_logs_dir}/{TRACE_SUBDIR}"
        command = (
            f"mkdir -p {shlex.quote(trace_dir)} && {REMOTE_AH} run"
            f" --prompt-file {REMOTE_PROMPT}"
            f" --model {shlex.quote(self.model_name)}"
            f" --trace-dir {shlex.quote(trace_dir)}"
        )
        if self._max_turns:
            command += f" --max-turns {int(self._max_turns)}"
        # The task container is already the isolation, and the core's own sandbox
        # would stop tasks that must write outside the working directory. Older
        # cores do not know the flag, so pass it only when `keyser run --help` lists it.
        command += f' $({REMOTE_AH} run --help 2>&1 | grep -q -- "--sandbox" && echo "--sandbox off")'
        command += f" > {shlex.quote(trace_dir)}/stdout.log 2> {shlex.quote(trace_dir)}/stderr.log"
        try:
            await self.exec_as_agent(environment, command=command, env=forwarded_env())
        finally:
            self.populate_context_post_run(context)

    @override
    def populate_context_post_run(self, context: AgentContext) -> None:
        apply_summary(read_summary(self.logs_dir / TRACE_SUBDIR), context)
