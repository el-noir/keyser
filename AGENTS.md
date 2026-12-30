# Working in this repository

These are instructions for coding agents, keyser included. People should read [CONTRIBUTING.md](CONTRIBUTING.md).

## Layout

- `packages/core`: the engine (loop, the five base tools, providers, profiles, sandbox, trace). Hard budget of 5,000
  lines, enforced by `bun run budget`. Imports nothing from the other packages.
- `packages/tools`: every tool beyond the base five.
- `packages/tui`: the full-screen session.
- `packages/cli`: the `keyser` command. The only package that wires the others together.
- `rig/`: a separate Python project that measures agents. It has its own tests and its own contract with the CLI
  in `rig/CONTRACT.md`. Do not change the `keyser run` flags or the trace files without updating both sides.

## Rules

- Run `bun run check` before you say a change is done. It type checks, runs the tests and checks the line budget.
- Model-specific behaviour is data: `packages/core/profiles/*.json` and `packages/core/providers.json`. Do not
  branch on model names in code.
- Files that must exist at run time are imported, never read from the source tree, so they work inside the
  compiled one-file program (`bun scripts/build-release.ts`).
- Text shown to users is plain, says what happened and what to do next, and never prints a key or token.
- Tests use stand-in servers and temporary folders. No test may call a real provider or touch the real home folder;
  set `KEYSER_HOME` to a temporary folder.
- Windows is a first-class target: no hard-coded `/`, no assumptions that `bash` exists.
