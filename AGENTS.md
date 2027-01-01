# Working in this repository

These are instructions for coding agents, keyser included. People should read [CONTRIBUTING.md](CONTRIBUTING.md).

## Layout

- `packages/core`: the engine (`loop/`, `providers/`, `auth/`, `model/`, `tools/`, `sandbox/`, `proof/`, trace).
  Hard budget of 5,000 lines, enforced by `bun run budget`. Imports nothing from the other packages.
- `packages/tools`: the work tools (ask, todo, helper agents, background jobs, skills, snapshots).
- `packages/web`, `packages/browser`, `packages/lsp`, `packages/mcp`, `packages/security`: one subsystem each.
- `packages/tui`: the full-screen session (`session/`, `components/`, `setup/`, `style/`).
- `packages/cli`: the `keyser` command. The only package that wires the others together.
- `packages/phone`: the page a phone loads to watch and steer the desktop app (`page/`, Preact, its own tsconfig) and
  the lock on its link (`src/seal.ts`), which the hub shares. The door itself is `packages/cli/src/serve/phone.ts`.
- `packages/protocol`: the types and line format between an app and `keyser serve`. Depends on nothing, not even Bun.
- `apps/desktop`: the desktop app (Electron, React). A package of its own with its own `bun.lock`, not in the workspace.
  It drives the agent only through `keyser serve`. Its rules and layout are in `apps/desktop/README.md`.
- `profiles/`: model families and providers as JSON. `themes/`: theme colours. `assets/`: pictures for the docs.
- `benchmarks/`: a separate Python project that measures agents. It has its own tests and its own contract with the CLI
  in `benchmarks/CONTRACT.md`. Do not change the `keyser run` flags or the trace files without updating both sides.

## Rules

- Run `bun run check` before you say a change is done. It type checks, runs the tests and checks the line budget.
- Model-specific behaviour is data: `profiles/models/*.json` and `profiles/providers.json`. Do not
  branch on model names in code.
- Files that must exist at run time are imported, never read from the source tree, so they work inside the
  compiled one-file program (`bun scripts/build-release.ts`).
- Text shown to users is plain, says what happened and what to do next, and never prints a key or token.
- Tests use stand-in servers and temporary folders. No test may call a real provider or touch the real home folder;
  set `KEYSER_HOME` to a temporary folder.
- Windows is a first-class target: no hard-coded `/`, no assumptions that `bash` exists.
