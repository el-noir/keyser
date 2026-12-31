# Roadmap

Where Keyser is going. Everything that was listed here as planned has shipped and moved to the
[changelog](CHANGELOG.md): overnight runs, worker agents, plain words, memory, private mode and proof by callback.
What comes next has not been decided, and what people ask for will shape it, so
[open an issue](https://github.com/el-noir/keyser/issues/new/choose) if something matters to you. The gaps we
know about are listed below.

## What Keyser is for

One idea runs through everything below: **an agent should show its work.** Keyser already refuses to call a task
done on its own word. It gives a receipt of what changed and what proves it, lets you undo anything, and in
security testing confirms a finding only by re-running the proof itself. New features have to fit that idea.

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
- **Proof by callback is HTTP only.** A blind flaw that can only make the target look a name up (DNS) cannot be
  confirmed that way yet.
- **Private mode needs the model on the same machine.** A model server elsewhere on your own network is refused.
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
