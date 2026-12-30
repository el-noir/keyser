# Proof, undo and replay

`keyser` does not ask you to take its word for the work. After a task that changed files it shows a receipt built from
what was recorded, it can put the folder back to any earlier point, and it can save the whole session as a page you
can share.

## The receipt

After each task that changed files, a receipt is shown and saved next to the trace as `receipt.json` and
`receipt.md`. It is built from the trace, never from what the model says about its own work.

```
Receipt
  Result    PROVED, test first
  Changed   + cart.test.js  (+9 -0)
            ~ cart.js  (+1 -1)
  Proof     node cart.test.js
            before the change: failed (step 2)
            after the change:  passed (step 4)
  Used      $0.0312 · 5 steps · 14.2s
```

| Result | What was seen |
| --- | --- |
| `PROVED, test first` | The same command failed before a file was changed and passed after it, or your check command failed at the start and passed at the end |
| `CHECKED` | A command, or your check command, passed after the last change. Nothing was seen failing first, so this shows the work runs, not that a test covers it |
| `NOT PROVED` | Nothing was run after the last change, the last command failed, the check still fails, or the run stopped early. The reason is on the same line |

```sh
keyser receipt          # the receipt of the last task in this folder
keyser receipt --md     # as Markdown, to paste into a pull request
keyser receipt --json   # for scripts; the exit code is 1 when the result is NOT PROVED
```

In a session, `/receipt` shows it again and `/receipt md` prints the Markdown.

## Fix a bug test-first

```sh
keyser fix "the cart total ignores quantity"
```

or `/fix <what is wrong>` in a session, or `--fail-first` on `keyser run`. The agent is told to first write or find a
test that fails because of the bug, run it, make the change, and run the same command again. The task is not
accepted as done until a command was seen failing before a change and passing after it. If the agent cannot get
there in three tries, the run ends as `NOT PROVED` and says why.

## Undo, redo and rewind

Before each message of yours and before each step that can change something, `keyser` records the whole folder. The
record covers everything in the folder, so a file a command deleted or rewrote comes back too, not only edits made
with the file tools.

| Command | What it does |
| --- | --- |
| `/undo` | Put the folder back to before the agent's last step. Again goes one step further |
| `/redo` | Bring back what the last `/undo` took away |
| `/rewind` | Pick one of your earlier messages. The folder and the conversation go back to just before it, the message is put in the typing box to change, and the old conversation stays saved under `/resume` |

The record is a git repository of `keyser`'s own under `~/.keyser/snapshots`, outside your project. It never touches
your project's own git history, index or settings, and it ignores the project's git settings, so a repository
cannot make it run anything. `node_modules`, virtual environments and `.git` are not recorded. Where git is not
installed, `/undo` falls back to the files the agent's own tools changed.

Undo covers the folder. It cannot take back what a command did outside it, such as a database change or a
deployment.

## Replay

```sh
keyser replay                 # writes replay.html for the last session in this folder
keyser replay -o review.html
```

or `/replay [file]` in a session. The page is one file with no outside links: it plays the session back step by step,
with each command, its output and the receipt. Text that looks like a key or a password is hidden when the page is
written. Read it through before you share it, because a pattern check cannot know every secret.
