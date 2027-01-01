# Overnight

Give Keyser a list of tasks and leave. It works through them one after another with nobody watching, and leaves a
report that says what finished, what did not and why, with a proof receipt for each finished task.

```sh
keyser overnight tasks.md --budget 5
```

## The task list

A Markdown list, one task for each top-level item. Lines under an item belong to it. An item ticked `[x]` is
skipped, and headings are only titles.

```markdown
# Tonight

- [ ] Fix the login redirect loop
  It happens when the session has expired. There is a failing case in auth.test.ts.
- [ ] Add a test for pages() with a size of zero
- [x] Update the README (did this myself)
```

For a short list, give the tasks on the command line instead: `keyser overnight -t "first task" -t "second task"`.

## What happens to each task

Before a task starts, the whole folder is recorded. Then:

| The task... | What Keyser does |
| --- | --- |
| finishes | Keeps the changes and writes its receipt: `PROVED, test first`, `CHECKED` or `NOT PROVED` |
| fails because the connection or the provider failed, and 15 minutes of trying again did not help | Puts the folder back, waits (15 seconds, a minute, then five), and starts the task again. After three retries it is marked `failed` |
| is refused because of a rate or plan limit | Puts the folder back and waits for the limit to lift: five minutes, a quarter of an hour, then half an hour at a time, for up to eight hours in all |
| is still going after 45 minutes | Stops it, puts the folder back and marks it `stuck`. The next task starts |
| reaches its budget or its limit on model calls | Puts the folder back and marks it `over budget` or `out of steps` |
| is refused the key or sign-in | Stops the night: waiting does not fix that |

So in the morning the folder holds the work of the tasks that finished, and nothing half-done.

`--only-proved` also puts back a task that finished but proved nothing.

## Closing the terminal

On Linux and macOS the work goes on when you close the terminal. `keyser overnight status` in the same folder shows how
far it is, and `keyser overnight stop` stops it: the task that is under way is put back, and `keyser overnight` carries
on with the rest later. On Windows closing the window stops the run in the same way, so leave it open.

## If the computer sleeps, restarts or loses power

Everything is written down after every step. Run `keyser overnight` again in the same folder, with no list, and
it carries on: finished tasks are not done twice, and the task that was cut off has its half-done changes put back
and starts again.

Time is counted only while the computer is awake, so a laptop that slept for six hours has not used up a task's
45 minutes. Keyser cannot wake a sleeping computer. For a run that must not stop, keep the machine awake (on a
Mac, `caffeinate -i keyser overnight tasks.md`; on Windows, set the power plan to never sleep while plugged in).

## Money

| Flag | What it limits |
| --- | --- |
| `--budget 5` | The whole night. A task never gets more than what is left, and when it is used up no more tasks start |
| `--task-budget 1` | Each task. Without it, your `budget` setting is used if you have one |

Failed tries cost money too, and they are counted. A budget needs a model whose price Keyser knows. With one it
does not know, a night that has a budget stops after its first task and says so, instead of spending uncounted;
use `--max-turns` to limit the work there.

## It never does what it would have asked about

Nobody is there to answer a question, so a step your permission setting would stop and ask about is **refused**,
not taken. The agent is told why and carries on another way or leaves that step out.

| Your setting | Overnight |
| --- | --- |
| `ask` | Every edit and command is refused. Not useful for overnight work |
| `auto-edit` (the default) | Edits are made. Commands run where the sandbox holds them; where there is no sandbox, only commands you have chosen "always allow" for run |
| `full-auto` | Nothing is refused, except a command after reading the web on a system with no sandbox |

**On Windows this matters most.** The Windows sandbox does not block the network, so with the default setting
every command is asked about, and overnight every command is refused: the agent can edit files but cannot run
your tests. The report counts the steps that were refused. To let a night run commands there, start it with
`--approvals full-auto`, or choose "always allow" in a session for the commands you trust (such as `npm test`).

Web pages from sites you have not allowed are not read, and outside (MCP) tools are not used, unless your setting
is `full-auto`.

## The report

When the list is done, a summary is printed and the full report is saved. `keyser overnight status` shows it
again.

```
Overnight report: 5 of 6 tasks finished, 2 with proof. Spent $3.2100.
  ✓  1  PROVED, test first  Fix the login redirect loop
  ✓  2  CHECKED  Add a test for pages() with a size of zero
  ✗  5  stuck: it was still going after 45m and was stopped  Migrate the settings table
```

The exit code is 0 only when every task finished.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `--budget <usd>` | none | The most the whole night may cost |
| `--task-budget <usd>` | your `budget` setting | The most one task may cost |
| `--task-timeout <time>` | `45m` | How long one try at a task may take: `90s`, `45m`, `2h` |
| `--retries <n>` | `3` | How many times a task is started again after a failure that should pass |
| `--max-wait <time>` | `8h` | How long, in all, to wait for a provider's limit to lift |
| `--only-proved` | off | Put back a task that finished without proof |
| `--check <command>`, `--fail-first` | your `check` setting | What a task must pass to count as proved, as in [proof](proof.md) |
| `--model`, `--effort`, `--max-turns`, `--sandbox`, `--approvals`, `--allow-net`, `--no-web` | your settings | As for any run |
| `--new` | off | Start a new list even though an earlier one here is unfinished |

## What it is not

It has been tested with a stand-in model and failures made on purpose: a provider that goes down, refuses for lack
of quota and drops the connection, a task that hangs, the program killed half-way, and a budget running out. It
has not yet been run for a whole night against a real provider.
