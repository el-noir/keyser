# Changelog

## 0.1.0

The greatest trick an agent ever pulled was making your bugs disappear.

The first release, and an early one.

### What is in it

- A full-screen terminal session with a transcript, tool cards with diffs, slash commands, arrow-key lists, undo
  of file changes, and a permission question before commands that no sandbox can hold.
- A first-run setup that asks for a provider, a key and a default model.
- Providers: Anthropic, OpenAI, Gemini, OpenRouter and any OpenAI-compatible endpoint with an API key; sign-in with
  a ChatGPT plan; Claude through an installed Claude Code.
- Per-model profiles, an effort setting that offers only the levels the chosen model takes, and a model list.
- Tools: read, write, edit, search and shell; web search and page reading; background commands; task lists;
  questions to the user; MCP servers and skills; a browser on the Chrome or Edge already installed; type errors
  after edits through language servers; helper agents.
- A sandbox for commands on Linux (bubblewrap) and macOS (sandbox-exec), on by default.
- A completion gate that can run your check command before the agent is allowed to say it is done.
- One-file programs for Linux, macOS and Windows with installers that verify checksums.
- The measuring rig in `rig/`, which scores this agent and others on the same tasks.

`keyser login claude` signs in with a Claude plan. Anthropic's terms do not allow that from programs other than its
own, and an account that does so can be limited. An API key carries no such risk.
