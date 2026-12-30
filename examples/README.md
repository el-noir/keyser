# Examples

Files you can copy and change. Each one is loaded by a test, so they stay valid as keyser changes.

| Path | What it is | Where it goes |
| --- | --- | --- |
| [`settings/team.json`](settings/team.json) | Settings a team commits for everyone: always sandboxed, always asking | `.keyser/config.json` in the project |
| [`settings/personal.json`](settings/personal.json) | One person's defaults: a model, an effort level, a check command | `~/.keyser/config.json` |
| [`providers.json`](providers.json) | Two extra providers: a local Ollama and a self-hosted endpoint | `~/.keyser/providers.json` |
| [`mcp.json`](mcp.json) | Two MCP servers, one local program and one remote with a token from the environment | `~/.keyser/mcp.json`, or `.keyser/mcp.json` in a project |
| [`skills/release-notes/`](skills/release-notes) | A skill: instructions the agent loads only when a task matches | `~/.keyser/skills/release-notes/` |
| [`AGENTS.md`](AGENTS.md) | Project instructions the agent reads at the start of every session | The project root |
| [`ci/github-actions.yml`](ci/github-actions.yml) | Running keyser without a terminal in CI | `.github/workflows/` |

The settings are described in [docs/reference/settings.md](../docs/reference/settings.md), providers in
[docs/guides/providers.md](../docs/guides/providers.md), and MCP servers and skills in [docs/guides/mcp.md](../docs/guides/mcp.md).
