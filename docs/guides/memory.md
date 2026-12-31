# Memory

Keyser keeps short notes between sessions, so you do not have to say the same things again: how the tests are
run in this project, a trap it fell into last week, that you like small commits.

The notes are two plain text files in your own Keyser folder. Nothing is hidden in a database, and nothing leaves
your computer except as part of what is sent to the model you chose.

| File | Holds | Read in |
| --- | --- | --- |
| `~/.keyser/memory/projects/<project>.md` | What is worth knowing about one project | Sessions in that project, from any of its folders |
| `~/.keyser/memory/you.md` | How you like things done | Every session |

## Seeing and changing it

```
keyser memory                        what is remembered, and where the files are
keyser memory add <note>             remember something about this project
keyser memory add --user <note>      remember something about you, for every project
keyser memory forget <words>         remove the note that holds these words
keyser memory clear                  remove every note about this project (--user: about you)
keyser memory path                   print the two file paths, to open them in an editor
```

Inside a session, `/memory` shows the notes and `/remember <note>` adds one about the project. Start the note with
`me:` for one about you: `/remember me: I prefer small commits`.

Editing the files by hand is fine. A note is a line that starts with `- `. Anything else you write in the file is
kept, and is not sent.

## How notes get there

- **You add them**, with the commands above.
- **The agent adds them** with its `remember` tool: when you state a preference or ask it to remember something,
  and when it learns something about the project that was hard to find and will matter again. Each time, the
  session shows a line saying what was remembered. It is told not to save progress on a task, or what the code or
  `AGENTS.md` already says.

When a note turns out to be wrong, the agent replaces it instead of adding a second one that disagrees.

## How notes are used

At the start of a session the notes travel with your first message, marked as notes from earlier sessions. The
agent is told that they are background and may be out of date: your message and the project's own files come
first, and a note should be checked before it is relied on.

At most about 4,000 characters of each file are sent, the newest notes first. `keyser memory` says when older
ones no longer fit, so you can remove what you do not need.

## What is kept out

- **Secrets.** A note that looks like it holds a key, a token or a password is refused, whoever tries to save it.
  A memory file is plain text that is sent to the model in every session.
- **Notes written under the influence of a web page.** Text from the web can carry instructions aimed at the
  agent, and a note would carry them into every later session. So once a session has read from the web or used an
  outside tool, a note waits for your yes each time, even with asking switched off. Where nobody is there to ask
  (`keyser -p`, the line-by-line session), it is refused, and the agent is told to say what it wanted to remember.
- **Long notes.** A note is one fact in one sentence, 300 characters at most.

In "ask" mode you are asked about every note, as for every edit.

## Where memory is not used

- `keyser run`, the command that benchmarks call, never reads or saves notes: each run must stand on its own.
  That also covers the tasks of `keyser overnight` and worker agents, which are started that way.
- `--no-memory` leaves it out of one session. `keyser config set memory off` turns it off until you turn it back
  on. A project's own settings file can turn memory off for that project, and cannot turn it on against your
  setting.

`AGENTS.md` is still the place for what everyone working on a project should follow: it lives in the
repository and is shared. Memory is yours alone and stays on your machine.
