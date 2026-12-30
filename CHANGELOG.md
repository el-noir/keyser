# Changelog

## 0.1.0

The first release. It is early: the parts below marked "not tried" have only run against stand-in servers and
programs in automated tests, never against the real service. Expect rough edges and please report them.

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

### What has been tried

- The automated tests pass on Linux and Windows in CI.
- The interface has been driven end to end in an emulated terminal against a stand-in model server.
- The release programs are built in CI and each is installed and started on Linux (x64 and arm64, glibc and musl),
  macOS (Apple silicon and Intel) and Windows before a release is published.
- The session has been opened by hand on Windows.

### What has not been tried

- **No task has been completed with a real model yet.** Every provider, model profile and tool has run only
  against stand-ins. This is the biggest gap.
- Sign-in with a ChatGPT plan has failed in the two real attempts so far (`invalid_grant`); a likely fix is in but
  unconfirmed. `ah login chatgpt --debug` shows what the server says.
- Claude through Claude Code has not been run with a signed-in account.
- The macOS sandbox, and macOS in general beyond starting the program in CI.
- Windows has no command sandbox, so `--sandbox on` refuses to run there.
- The rig has not measured this agent or any other with a real model, so there are no scores to report.

### Before you use a Claude plan

Signing in with a Claude Pro or Max plan from a program other than Anthropic's own may not be allowed by
Anthropic's terms. Read them and decide for yourself; an Anthropic API key is the route that is clearly allowed.
