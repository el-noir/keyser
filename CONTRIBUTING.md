# Contributing

```sh
bun install
bun run check                 # type check, tests, and the engine's 5,000-line budget
cd rig && uv run pytest -q    # the rig's own tests
```

- `packages/core` is the engine and has a hard budget of 5,000 lines. New tools and features go in
  `packages/tools`, `packages/cli` or `packages/tui` unless the loop itself must change.
- `apps/desktop` is installed and checked by itself; see [its README](apps/desktop/README.md).
- Model behaviour belongs in data (`profiles/models/*.json`, `profiles/providers.json`), not in code.
- A change to how the agent behaves should come with a test, and where it can, with a rig run that shows the effect.
- User-facing text is plain and says what to do next.

[docs/architecture/overview.md](docs/architecture/overview.md) shows how the packages fit and where a new thing belongs.
[docs/reference/releasing.md](docs/reference/releasing.md) covers cutting a release.

## Branches

- `main` is what is released. Nothing is committed to it directly.
- `dev` is where work comes together. Start every work branch from the latest `dev`, and open your pull request
  against `dev`.
- When `dev` is ready to ship, a pull request from `dev` to `main` brings it over, and the release is cut from
  `main`.

```sh
git fetch origin
git checkout -b my-change origin/dev
# work, commit, push, then open a pull request with base `dev`
```

The checks run on every pull request, whichever branch it targets.
