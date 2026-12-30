---
name: release-notes
description: Write release notes or a changelog entry from the commits since the last release
---
Release notes are for people who use the product and have not read the code.

1. Find the range. The last release is the newest version tag: `git describe --tags --abbrev=0`. The changes are
   `git log --no-merges <tag>..HEAD`. If the project keeps a CHANGELOG.md, read its newest entries first and copy
   their headings, tense and length exactly.
2. Read the commits, and the diff of any commit whose message does not say what a user would notice. Leave out
   work a user cannot see: refactors, test changes, CI, version bumps.
3. Group what is left, in this order, and skip a group that is empty:
   - **Breaking changes**: what stops working and what to do instead. Give the exact command or setting.
   - **New**: what a user can now do, starting with the most useful.
   - **Changed**: behaviour that is different but still works.
   - **Fixed**: the symptom the user saw, not the cause in the code.
4. One line each. Start with what the user can do or will see, not with the name of a function. Link the pull
   request or issue number when the commit names one.
5. Check every claim against the code as it is now: a feature that was added and then removed in the same range
   does not belong.

Do not invent a version number or a date. Ask, or leave the heading as "Unreleased", unless the user gave one or
the project's own files (package.json, Cargo.toml, pyproject.toml) already carry the new version.
