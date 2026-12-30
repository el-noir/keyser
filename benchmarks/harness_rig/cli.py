"""`rig run` starts the same suite for several agents. `rig report` scores what ran."""

from __future__ import annotations

import argparse
import os
import re
import shlex
import shutil
import subprocess
import sys
import tomllib
from datetime import datetime, timezone
from pathlib import Path

from harness_rig import report

RIG_DIR = Path(__file__).resolve().parent.parent

# Agents the rig adds on top of Harbor's built-in ones (pi, claude-code, codex, ...).
CUSTOM_AGENTS = {
    "core": "harness_rig.agents.core_agent:CoreAgent",
    "omp": "harness_rig.agents.omp_agent:OmpAgent",
}


def load_suites(path: Path) -> dict[str, dict]:
    return tomllib.loads(path.read_text()).get("suites", {})


def harbor_executable() -> str:
    beside_python = Path(sys.executable).parent / "harbor"
    if beside_python.is_file():
        return str(beside_python)
    found = shutil.which("harbor")
    if not found:
        raise SystemExit("harbor is not installed. Run `uv sync` in benchmarks/ first.")
    return found


def slug(text: str) -> str:
    return re.sub(r"[^a-zA-Z0-9]+", "-", text).strip("-").lower()


def build_command(
    *,
    suite_name: str,
    suite: dict,
    agent: str,
    model: str,
    attempts: int,
    jobs_dir: Path,
    stamp: str,
    agent_dir: Path | None,
    concurrent: int,
    tasks: list[str],
    limit: int | None,
    extra: list[str],
) -> list[str]:
    command = [harbor_executable(), "run"]
    if "path" in suite:
        command += ["--path", str((RIG_DIR / suite["path"]).resolve())]
    elif "dataset" in suite:
        command += ["--dataset", suite["dataset"]]
    else:
        raise SystemExit(f"suite {suite_name!r} needs a path or a dataset in suites.toml")

    if agent in CUSTOM_AGENTS:
        command += ["--agent", CUSTOM_AGENTS[agent]]
        if agent == "core":
            if agent_dir is None:
                raise SystemExit("the core agent needs --agent-dir")
            command += ["--ak", f"agent_dir={agent_dir.resolve()}"]
    else:
        command += ["--agent", agent]

    command += ["--model", model, "-k", str(attempts), "-n", str(concurrent)]
    command += ["--jobs-dir", str(jobs_dir), "--job-name", f"{suite_name}-{slug(agent)}-{slug(model)}-{stamp}"]
    for pattern in [*suite.get("include", []), *tasks]:
        command += ["--include-task-name", pattern]
    if limit:
        command += ["--n-tasks", str(limit)]
    return command + extra


def run(args: argparse.Namespace) -> int:
    suites = load_suites(RIG_DIR / "suites.toml")
    if args.suite not in suites:
        raise SystemExit(f"unknown suite {args.suite!r}. Known: {', '.join(sorted(suites))}")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    env = dict(os.environ)
    env.setdefault("HARBOR_TELEMETRY", "0")
    env["PYTHONPATH"] = os.pathsep.join(filter(None, [str(RIG_DIR), env.get("PYTHONPATH", "")]))

    worst = 0
    for agent in [a.strip() for a in args.agents.split(",") if a.strip()]:
        command = build_command(
            suite_name=args.suite,
            suite=suites[args.suite],
            agent=agent,
            model=args.model,
            attempts=args.attempts,
            jobs_dir=args.jobs_dir,
            stamp=stamp,
            agent_dir=args.agent_dir,
            concurrent=args.concurrent,
            tasks=args.task or [],
            limit=args.limit,
            extra=args.harbor_args,
        )
        print("$ " + shlex.join(command), flush=True)
        if args.dry_run:
            continue
        code = subprocess.run(command, env=env, cwd=RIG_DIR).returncode
        if code != 0:
            print(f"harbor exited with {code} for agent {agent}", file=sys.stderr)
        worst = max(worst, code)
    return worst


def show_report(args: argparse.Namespace) -> int:
    trials = report.load_trials(args.jobs_dir)
    if args.suite:
        trials = [t for t in trials if t.job.startswith(f"{args.suite}-")]
    if args.model:
        trials = [t for t in trials if t.model == args.model]
    rows = report.summarize(trials, report.load_prices(RIG_DIR / "prices.toml"), common_tasks_only=not args.all_tasks)
    text = report.to_json(rows) if args.json else report.to_markdown(rows)
    if args.out:
        args.out.write_text(text)
    print(text, end="")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="rig", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    run_parser = commands.add_parser("run", help="run one suite for one or more agents on one model")
    run_parser.add_argument("--suite", required=True)
    run_parser.add_argument("--agents", required=True, help="comma-separated: pi,omp,claude-code,codex,core")
    run_parser.add_argument("--model", required=True, help="provider/model, the same for every agent")
    run_parser.add_argument("-k", "--attempts", type=int, default=2, help="attempts per task (default 2)")
    run_parser.add_argument("-n", "--concurrent", type=int, default=2, help="trials at once (default 2)")
    run_parser.add_argument("--task", action="append", help="only tasks matching this glob; repeatable")
    run_parser.add_argument("--limit", type=int, help="at most this many tasks")
    run_parser.add_argument("--agent-dir", type=Path, default=RIG_DIR.parent)
    run_parser.add_argument("--jobs-dir", type=Path, default=RIG_DIR / "jobs")
    run_parser.add_argument("--dry-run", action="store_true", help="print the commands and stop")
    run_parser.add_argument("harbor_args", nargs="*", help="after --, passed to harbor unchanged")
    run_parser.set_defaults(handler=run)

    report_parser = commands.add_parser("report", help="score finished runs")
    report_parser.add_argument("--jobs-dir", type=Path, default=RIG_DIR / "jobs")
    report_parser.add_argument("--suite", help="only runs of this suite")
    report_parser.add_argument("--model", help="only this model")
    report_parser.add_argument("--all-tasks", action="store_true", help="do not restrict to tasks every agent ran")
    report_parser.add_argument("--json", action="store_true")
    report_parser.add_argument("--out", type=Path)
    report_parser.set_defaults(handler=show_report)

    args = parser.parse_args(argv)
    return args.handler(args)


if __name__ == "__main__":
    raise SystemExit(main())
