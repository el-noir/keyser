# Getting help

## First, ask Keyser

```sh
keyser doctor
```

It checks the install, your default model, your key or sign-in, the command sandbox, the browser and your skills,
and says how to fix what is wrong. Most problems end here. `keyser doctor --offline` skips the checks that need the
network.

## Read

- `keyser --help` lists every command and flag, and `/help` inside a session lists the session's own.
- The [guides](docs) cover the first run, settings, providers, the sandbox, proof and security testing.
- The [changelog](CHANGELOG.md) says what changed in the version you have (`keyser --version`).
- The [roadmap](ROADMAP.md) lists what is planned and what Keyser does not do well yet.

## Something is broken

[Open a bug report](https://github.com/el-noir/keyser/issues/new/choose). Search the
[open issues](https://github.com/el-noir/keyser/issues) first. A report we can act on has:

- what `keyser --version` and `keyser doctor` print;
- your system and terminal (for example Windows 11, Windows Terminal, PowerShell);
- the exact command or message, what you expected, and what happened.

A session can be saved as one page with `keyser replay -o session.html`. Things that look like keys or passwords
are hidden in it, but **read it through before you attach it**: it holds your prompts, the files the agent read and
the commands it ran.

## An idea or a question

[Open an issue](https://github.com/el-noir/keyser/issues/new/choose) with the feature request form, or a blank one
for a question. Say what you were trying to get done; that helps more than the feature you have in mind.

## A security problem

Do not open a public issue. Report it privately as [SECURITY.md](SECURITY.md) describes.

## What to expect

Keyser is an open-source project. Issues are read; there is no promised reply time and no paid support.
