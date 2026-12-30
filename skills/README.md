# Skills that come with Keyser

Each folder here is a skill: instructions the agent loads when a task calls for them. These five are built into
every copy of `keyser`, so they work with nothing set up:

| Skill | When the agent loads it |
| --- | --- |
| [code-review](code-review/SKILL.md) | You ask it to review a change, a branch or a pull request |
| [commit-message](commit-message/SKILL.md) | You ask for a commit message |
| [debugging](debugging/SKILL.md) | A bug, a crash or a failing test needs its cause found |
| [release-notes](release-notes/SKILL.md) | You ask for release notes or a changelog entry |
| [security-review](security-review/SKILL.md) | You ask it to check code for security holes |

`keyser skills` lists what a session will have. Only each skill's name and description are sent to the model
until it loads one.

## Change one, or add your own

A skill of your own with the same name replaces the built-in one. Put a folder with a `SKILL.md` in
`~/.keyser/skills/` (yours, everywhere) or `.keyser/skills/` in a project (shared with your team):

```markdown
---
name: code-review
description: Review a change the way our team does it
---
Your instructions.
```

## Contribute one

1. Add `skills/<name>/SKILL.md` with a `name` and a one-line `description` that says when to use it.
2. Add its line to `packages/tools/src/builtin-skills.ts`. A test fails if a folder here is missing from that file.
3. Keep it short, in plain steps, and true for any project: no team's private rules.
