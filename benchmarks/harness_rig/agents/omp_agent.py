"""Harbor adapter for omp (oh-my-pi), installed from its published package.

Harbor ships adapters for Pi, Claude Code and Codex but not for omp. This one
follows the invocation omp's own benchmark rig uses (MIT,
packages/metaharness/agent/omp_local.py): print mode, JSON events, no saved
session, auto-approve, prompt as a positional argument after `--`.
"""

from __future__ import annotations

import json
import shlex
from pathlib import Path
from typing import override

from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

from harness_rig.agents.core_agent import forwarded_env

PACKAGE = "@oh-my-pi/pi-coding-agent"
DEFAULT_OMP_VERSION = "19.9.0"
BUN_VERSION = "1.4.5"
APP_DIR = "$HOME/.omp-benchmarks/app"
OUTPUT_FILE = "omp.jsonl"

_INSTALL_SYSTEM_PACKAGES = """
set -e
if command -v curl >/dev/null 2>&1 && command -v unzip >/dev/null 2>&1; then exit 0; fi
if command -v apt-get >/dev/null 2>&1; then
  apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl unzip ca-certificates
elif command -v apk >/dev/null 2>&1; then
  apk add --no-cache curl unzip ca-certificates libstdc++ libgcc
elif command -v dnf >/dev/null 2>&1; then
  dnf install -y curl unzip
elif command -v yum >/dev/null 2>&1; then
  yum install -y curl unzip
else
  echo "omp adapter: no known package manager to install curl and unzip" >&2; exit 5
fi
"""

_INSTALL_BUN = f"""
set -e
if ! command -v unzip >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
  echo "omp adapter: curl and unzip are required" >&2; exit 5
fi
case "$(uname -m)" in
  x86_64) arch=x64 ;;
  aarch64|arm64) arch=aarch64 ;;
  *) echo "omp adapter: unsupported CPU $(uname -m)" >&2; exit 5 ;;
esac
libc=""
if ldd --version 2>&1 | grep -qi musl; then libc="-musl"; fi
mkdir -p "$HOME/.bun/bin"
curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v{BUN_VERSION}/bun-linux-$arch$libc.zip"
unzip -oq /tmp/bun.zip -d /tmp/bun-unzip
mv /tmp/bun-unzip/*/bun "$HOME/.bun/bin/bun"
chmod +x "$HOME/.bun/bin/bun"
rm -rf /tmp/bun.zip /tmp/bun-unzip
"""


def sum_usage(path: Path) -> dict | None:
    """Add up assistant usage from omp's JSON event stream. None when there is none."""
    totals = {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "cost": 0.0, "turns": 0}
    try:
        handle = path.open(errors="replace")
    except OSError:
        return None
    with handle:
        for line in handle:
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if not isinstance(event, dict) or event.get("type") != "message_end":
                continue
            message = event.get("message")
            if not isinstance(message, dict) or message.get("role") != "assistant":
                continue
            usage = message.get("usage")
            if not isinstance(usage, dict):
                continue
            totals["turns"] += 1
            totals["input"] += int(usage.get("input", 0) or 0)
            totals["output"] += int(usage.get("output", 0) or 0)
            totals["cache_read"] += int(usage.get("cacheRead", 0) or 0)
            totals["cache_write"] += int(usage.get("cacheWrite", 0) or 0)
            cost = usage.get("cost")
            if isinstance(cost, dict):
                totals["cost"] += float(cost.get("total", 0.0) or 0.0)
    return totals if totals["turns"] else None


class OmpAgent(BaseInstalledAgent):
    def __init__(self, *args, omp_version: str | None = None, thinking: str | None = None, **kwargs):
        super().__init__(*args, **kwargs)
        self._omp_version = omp_version or self._version or DEFAULT_OMP_VERSION
        self._thinking = thinking

    @staticmethod
    @override
    def name() -> str:
        return "omp"

    def _omp(self) -> str:
        return f'"$HOME/.bun/bin/bun" "{APP_DIR}/node_modules/{PACKAGE}/dist/cli.js"'

    @override
    def get_version_command(self) -> str | None:
        return f'export PATH="$HOME/.bun/bin:$PATH"; {self._omp()} --version'

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        await self.exec_as_root(environment, command=_INSTALL_SYSTEM_PACKAGES, timeout_sec=600)
        await self.exec_as_agent(environment, command=_INSTALL_BUN, timeout_sec=600)
        spec = shlex.quote(f"{PACKAGE}@{self._omp_version}")
        await self.exec_as_agent(
            environment,
            command=(
                'set -e; export PATH="$HOME/.bun/bin:$PATH"; '
                f'mkdir -p "{APP_DIR}"; cd "{APP_DIR}"; '
                "printf '{}' > package.json; "
                f"bun add {spec}"
            ),
            timeout_sec=900,
        )

    @override
    @with_prompt_template
    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        if not self.model_name or "/" not in self.model_name:
            raise ValueError("Pass a model as provider/model")
        provider, model = self.model_name.split("/", 1)
        parts = [
            self._omp(),
            "--print",
            "--mode json",
            f"--provider {shlex.quote(provider)}",
            f"--model {shlex.quote(model)}",
            "--no-session",
            "--auto-approve",
        ]
        if self._thinking:
            parts.append(f"--thinking {shlex.quote(self._thinking)}")
        parts += ["--", shlex.quote(instruction)]
        output = f"{self.environment_logs_dir}/{OUTPUT_FILE}"
        command = (
            'export PATH="$HOME/.bun/bin:$PATH"; '
            + " ".join(parts)
            + f" < /dev/null > {shlex.quote(output)} 2>&1"
        )
        try:
            await self.exec_as_agent(environment, command=command, env=forwarded_env())
        finally:
            self.populate_context_post_run(context)

    @override
    def populate_context_post_run(self, context: AgentContext) -> None:
        usage = sum_usage(self.logs_dir / OUTPUT_FILE)
        if usage is None:
            return
        context.n_input_tokens = usage["input"] + usage["cache_read"]
        context.n_output_tokens = usage["output"]
        context.n_cache_tokens = usage["cache_read"]
        context.cost_usd = usage["cost"] if usage["cost"] > 0 else None
        context.metadata = {"turns": usage["turns"], "cache_write_tokens": usage["cache_write"]}
