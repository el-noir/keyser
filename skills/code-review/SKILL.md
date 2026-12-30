---
name: code-review
description: Review a change (a diff, a branch or a pull request) for bugs before it is merged
---
Review the change itself, not the whole codebase. The goal is a short list of real problems the author would
want to fix, each one checked.

1. Find the change. With no other instruction it is the uncommitted work: `git status`, then `git diff HEAD`. For a
   branch use `git diff $(git merge-base HEAD <base>)...HEAD`, where the base is the branch it will merge into.
2. Read each changed file in full around the changed lines, not only the diff. Most real bugs are in how the new
   lines meet code the diff does not show: callers, error paths, the type a value really has.
3. For every changed function, find who calls it (search for its name) and check the callers still hold.
4. Look for, in this order:
   - wrong behaviour: an inverted condition, an off-by-one, a missing `await`, a value that can be empty or absent,
     an error that is swallowed, a resource that is not closed;
   - behaviour that changed for callers the author did not touch;
   - anything that touches a file path, a shell command, a query or a web request with text from outside;
   - a test that passes without testing the change, or a change with no test where the project tests such code.
5. Check each suspicion before reporting it. Run the test, write a three-line script, or read the code until you
   are sure. Drop what you cannot stand behind; say "not checked" on what you keep but could not run.

Report most serious first. For each finding give the file and line, what goes wrong and with what input, and the
smallest fix. Do not report style, naming or formatting unless the project's own rules (AGENTS.md, a linter
config) are broken. If nothing is wrong, say so in one line and name what you checked.

Do not edit files during a review unless the user asked for fixes as well.
