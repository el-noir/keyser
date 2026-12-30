---
name: commit-message
description: Write a commit message for the staged changes in this project's own style
---
1. Look at what will be committed: `git diff --cached --stat`, then `git diff --cached`. If nothing is staged, say
   so and show `git status --short`; do not stage files unless asked.
2. Read the project's last messages, `git log -n 15 --format=%s%n%b---`, and follow what they do: a prefix such as
   `fix:` or `core:`, sentence case or lower case, a full stop or none, how long the subject is. The project's
   style wins over any rule below.
3. Write the subject: what the commit does, as a command ("Add", "Fix", "Remove"), in 72 characters or fewer, with
   no file names unless the file is the point.
4. Add a body only when the diff does not explain itself. Say why the change was needed and anything a later
   reader would get wrong: a behaviour that looks like a bug and is not, a follow-up that is still owed. Wrap at 72.
5. If the staged work is two unrelated changes, say so and offer one message per change with the files for each.

Show the message and stop. Run `git commit` only when the user asked you to commit. Never add a line that names
yourself, a tool or a model as an author.
