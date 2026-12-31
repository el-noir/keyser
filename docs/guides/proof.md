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

## The badge

`keyser receipt --md` ends with a badge when the work was proved, and the replay page shows the same badge:

| Receipt | Badge |
| --- | --- |
| `PROVED, test first` | ![Proved by Keyser](../../assets/badges/proved.svg) |
| `CHECKED` | ![Checked by Keyser](../../assets/badges/checked.svg) |
| `NOT PROVED` | none |

It links to Keyser. The badge is a picture anyone could paste, so it proves nothing by itself: the receipt under
it is the proof, and the replay shows every step behind the receipt. `--no-badge` leaves it out.

## Try it several ways

```sh
keyser best "make the slow search fast" -n 3
keyser best "the cart total ignores quantity" --fail-first --models openai/gpt-5.5,anthropic/claude-sonnet-5
```

The task is run two to six times side by side, each in its own copy of the folder, so the attempts cannot touch
each other or your files. When all have ended, they are ranked by what was recorded, not by what they say:

1. proved test-first,
2. your check command passed,
3. some command passed after the last change,

and among equals the smaller change wins, then the cheaper run. The best attempt's files are brought into your
folder and its receipt is shown. If no attempt proved anything, nothing is changed and the attempts are kept for you
to look at.

| Flag | Effect |
| --- | --- |
| `-n <count>` | How many attempts, 2 to 6. Default 3 |
| `--models a,b` | Give the attempts different models, in turn |
| `--check <command>` | The command every attempt must pass. Your saved check is used when there is one |
| `--fail-first` | Each attempt must show a test failing first |
| `--budget <usd>` | The most each attempt may cost |
| `--no-apply` | Rank them and change nothing here |
| `--keep` | Keep the attempts' folders afterwards |

`node_modules` and Python virtual environments are shared with the original and can be read, not written. `.git` is
not copied, so an attempt cannot use git or touch your history. Files you change yourself while the attempts run
are never overwritten: if the best attempt changed the same file, it is left in its own folder and you are told
where. Every attempt costs what a normal run costs, so three attempts cost about three times as much. It needs git
installed, and is not available in a folder with a security engagement.

## A budget for each task

```sh
keyser config set budget 0.50     # every task, from now on
keyser --budget 2                 # this session
```

or `/budget 0.50` and `/budget off` in a session; add `save` to keep it. At four fifths of the amount the agent is
told to wrap up: finish the change it is in, leave the files working, and say what is left. At the limit it is
stopped. Sending "continue" gives the next task the same amount again.

The cost is counted between the model's replies, so a task can end a little over the limit, by at most one reply.
A limit can only be kept for a model whose price is known. For others, and for Claude Code doing the work,
`keyser` says at the start that the budget cannot be kept. A project's own settings file may lower your budget
and may not raise it. `--max-cost` is a different, harder limit on the whole session, meant for scripts.
