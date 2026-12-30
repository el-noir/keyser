# Roadmap

What is planned for Keyser, in the order we expect to build it. Nothing here has a date: an item moves to the
[changelog](CHANGELOG.md) when it ships, and not before. The order changes when people tell us what they need, so
[open an issue](https://github.com/el-noir/keyser/issues/new/choose) if something here matters to you or is missing.

## What Keyser is for

One idea runs through everything below: **an agent should show its work.** Keyser already refuses to call a task
done on its own word. It gives a receipt of what changed and what proves it, lets you undo anything, and in
security testing confirms a finding only by re-running the proof itself. New features have to fit that idea.

## Next

- **Overnight mode.** Hand Keyser a list of tasks and leave. It works through them inside your budget, carries on
  after a dropped connection, a provider's rate limit or a restart, gives up on a task that is stuck, never takes a
  step your permission setting would have asked about, and leaves a report with a receipt for each task.
- **A "Proved by Keyser" badge** for shared receipts and replays, which links to the proof.

## After that

- **Plain-language mode.** Explanations in everyday words for people who do not write code, with the same proof
  underneath.
- **Memory.** What Keyser learned about a project and how you like things done, kept between sessions in files
  you can read and edit.
- **Private mode.** For code that must not leave your machine: local models only, the web off, and a check that
  nothing was sent.
- **Stronger proof for security findings.** Catching the bugs that only show when the target calls back to you
  (blind injection, server-side requests), with the callback as the evidence.

## Known gaps

These are things Keyser does not do well yet. We would rather list them than have you find them.

- **Windows: the network is not blocked for commands.** The Windows sandbox stops writes outside the project. It
  does not stop a command reaching the network, which needs administrator rights to set up. Planned as an opt-in.
- **Windows: no sandbox for Git Bash.** The sandbox there runs commands in PowerShell.
- **macOS: the sandbox is the least tested.** No automatic test runs on a Mac yet, so reports from Mac users are
  especially welcome.
- **No published container image.** [`docker/`](docker) builds one from source.
- **No published benchmark results.** The measuring rig is in the repository; numbers against other agents will be
  published with everything needed to repeat them.
- **Sign-in to remote MCP servers** (OAuth) is not built; a server that takes a token in a header works.

## Good places to start contributing

These need no knowledge of the engine:

- **A skill** in [`skills/`](skills): a page of instructions for a kind of work, built into every copy of Keyser.
- **A schema fix** in [`schemas/`](schemas), when your editor is wrong about a settings file.
- **A journey** in [`tests/e2e`](tests/e2e): something you do with Keyser every day that no test covers yet.
- **An example** in [`examples/`](examples) for a setup people ask about.

[CONTRIBUTING.md](CONTRIBUTING.md) has the rules and how to run the checks.

## Not planned

- **Removing a model's safety refusals.** Security testing in Keyser is for systems you have permission to test,
  and it holds itself to the scope you set.
