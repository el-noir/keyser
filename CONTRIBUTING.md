# Contributing

```sh
bun install
bun run check                 # type check, tests, and the engine's 5,000-line budget
cd rig && uv run pytest -q    # the rig's own tests
```

- `packages/core` is the engine and has a hard budget of 5,000 lines. New tools and features go in
  `packages/tools`, `packages/cli` or `packages/tui` unless the loop itself must change.
- Model behaviour belongs in data (`packages/core/profiles/*.json`, `packages/core/providers.json`), not in code.
- A change to how the agent behaves should come with a test, and where it can, with a rig run that shows the effect.
- User-facing text is plain and says what to do next.

To cut a release: set the version in `packages/cli/package.json`, add its section to `CHANGELOG.md`, and push a tag
`v<version>`. CI builds, tries and publishes it.
