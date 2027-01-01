# The session

`keyser` in a terminal opens a session: the conversation fills the screen from the top, you type at the bottom, and the
two lines under it show the model, how often the agent asks, the sandbox, the folder and branch, and what has been used so far.

## Keys

| Key | What it does |
| --- | --- |
| Enter | Send the message |
| Shift+Enter | Add a line |
| Esc | Interrupt the agent. The conversation is kept, so you can correct it and carry on |
| Shift+Tab | Change when the agent asks before acting |
| `/` | Complete a command |
| `@` | Complete a file name |
| Ctrl+C | Clear what you typed. Twice on an empty line quits, also while the agent works |

You can type while the agent works. A message sent then reaches it before its next step, without stopping it.

## Commands

| Command | What it does |
| --- | --- |
| `/help` | Show the commands and keys |
| `/model [provider/model]` | Choose the model for this session and keep the conversation (`keyser model` outside a session sets your default). Without a name it lists every model you can use now, from each provider you are signed in to; type to narrow the list. For Claude Code it offers the family names and exact versions |
| `/permissions` | Turn asking on or off, save that as your default, and manage commands you always allow |
| `/effort [level]` | Choose how hard the model thinks, from the levels this model accepts. Saved as your default |
| `/settings` | Every setting in one list: model, effort, asking, web, sandbox, theme, code changes, task panel, code checks |
| `/theme [name]` | Choose the colours: `terminal`, `night`, `ember`, `ocean`, `daylight` or `mono`. Takes hold at once and is saved as your default |
| `/status` | The model, effort, sign-in, folder, safety and session in use |
| `/export [file]` | Save the conversation as a Markdown file in the project folder |
| `/mode [ask\|auto-edit\|full-auto]` | Switch the approval mode by name |
| `/new` | Start a new conversation. The current one stays saved |
| `/resume` | Continue an earlier conversation from this folder |
| `/compact` | Summarise the conversation so far, to make room in a long session |
| `/undo`, `/redo` | Put the folder back to before the agent's last step, or bring that back |
| `/rewind` | Go back to one of your earlier messages: the folder and the conversation |
| `/fix <what is wrong>` | Fix a bug test-first: a test must fail before the change and pass after it |
| `/receipt [md]` | Show the proof receipt of the last task again |
| `/replay [file]` | Save this session as one web page that plays it back |
| `/scope`, `/findings` | The [security engagement](security-testing.md) this session is held to, and its findings |
| `/diff` | Show what has changed in this folder, from git |
| `/budget [dollars\|off]` | Limit what one task may cost. See [Proof, undo and replay](proof.md) |
| `/cost` | Show tokens and cost so far |
| `/init` | Have the agent write `AGENTS.md` for this project |
| `/quit` | Leave. `keyser -c` continues where you stopped |

## Permissions

`/permissions` is the one place for this. It sets how often the agent asks, for this session or as your default, and
lists the commands you chose to always allow.

| Choice | Edits to files | Commands |
| --- | --- | --- |
| Ask before every change (`ask`) | Asks | Asks |
| Edit freely (`auto-edit`, the default) | Runs | Runs inside the [sandbox](../reference/sandbox.md). Asks where the system has none, which includes Windows |
| Never ask (`full-auto`) | Runs | Runs |

Reading and searching files never ask. Reading a web page asks once per site; see [The web](web.md). Shift+Tab steps through the three for the current session, and the footer always
shows which one is on.

When the agent does ask, you can answer:

- **Yes** (`y`).
- **Yes, and always allow this command** (`a`). The command's start, such as `git status` or `bun test`, is saved to
  `~/.keyser/allowed-commands.json` and never asks again, in any session. A line that chains commands with `&&`, `;` or
  a pipe, such as `cd app && npm test`, runs without a question once every command on it is allowed, and one yes can
  allow up to three of them. A line with a redirect, a substitution, brackets or `&` always asks, so an allowed start
  cannot carry a second command along.
- **Yes, and stop asking this session** (`s`).
- **No** (`n`), or **No, and tell it what to do instead** (`e`).

Turning asking off on a system with no sandbox means commands run with nothing holding them back. `keyser` says so and
asks you to confirm before it does that.

Outside a session: `keyser config set approvals <ask|auto-edit|full-auto>` saves the default, and `--approvals <mode>` sets
it for one session. First-time setup asks for it too. A project's own settings file can only make it stricter, and
cannot add always-allowed commands.

`keyser -p`, `keyser run` and the line-by-line session (`--plain`, or when input or output is piped) never ask: they are for
scripts and rely on the sandbox alone.

## The proof check

An agent that says "done" is not proof that the work is right. Give `keyser` a command that proves it, and the agent may
only finish once that command passes:

```sh
keyser config set check "bun test"     # every session and run from now on
keyser --check "npm test"              # this session only
```

When the agent stops after changing something, the command runs. If it fails, its output goes back to the agent, which
keeps working, up to three times. The session shows a line each time that happens. If the check still fails at the end,
the reply carries an "Unverified" warning.

Without a command, a lighter rule is on by default: the agent is sent back once if it changed files and then ran
nothing, or if its last command failed. An edit to documentation alone (`.md`, `.rst`, `.adoc`) does not count:
nothing can be run to prove prose. `--no-gate` turns the check off for one run, and `keyser config set gate off`
turns it off until you set it back to `on`.

## Long sessions

A model can only read so much at once. When a conversation nears that limit, `keyser` has the model write notes on the work
so far (what you asked, what was done, what was learned, what is next) and carries on from the notes in place of the full
history. A line in the session says when this happens, and `keyser run` does the same. Your project's `AGENTS.md`, what
was remembered and your last request are kept word for word. `/compact` does it on request, which also makes each later step cheaper.

The limit comes from the model's profile (`contextWindow`). For a model whose limit `keyser` does not know, the notes are
written the first time the provider refuses a request as too long, and the request is sent again.

## When the connection drops

An answer that is cut off is thrown away and asked for again, and the work carries on from there. Nothing of the
half answer stays in the conversation, and a file is never written from a change that arrived only in part. One
line says what happened and when the next try is due:

```
↻ The connection dropped. Trying again in 4 seconds.
```

The waits grow from a second to a minute. Keyser keeps trying for 6 hours in a session you have open, and for
15 minutes in `keyser run`. Only time the computer is awake counts, so you can close a laptop in the middle of a
task and carry on later. Press Esc, or Stop in the app, to stop waiting.

The same happens when the provider is overloaded, sends an error in the middle of an answer, or goes quiet. When it
says how long to wait, Keyser waits that long. A wrong key, an unknown model or an empty account ends the task at
once, because waiting does not fix those.

A model on your own computer is given longer before Keyser takes it for stuck: an hour to start its answer, and
15 minutes between two words.

## When it ends, or is cut off

The conversation is saved when you send a message and again after every step, so closing the window, a restart or a
crash loses nothing that was said or done. However `keyser` ends, it stops the commands and background jobs it
started, and puts the terminal back as it was.

When the last work in a folder was cut off in the middle, the next `keyser` there says so and offers to carry on. To
do something else, just start typing. `/resume` marks such conversations as "cut off".

- **Two windows.** When the same conversation is carried on in two windows, the second one to save continues as a
  conversation of its own, with "(copy)" in its name, and says so. Nothing either of them wrote is lost.
- **A full disk, or a folder that may not be written.** The work goes on. The session says once that the conversation
  is not being saved and why, keeps trying, and says when it is saved again.
- **A damaged file.** Of each conversation the save before the last is kept too. When the file itself cannot be read,
  that one is opened, and a line says from when it is.
- **A single task.** `keyser -p` and `keyser run` save their conversation too. `keyser -c` carries on with it in a
  session, and `keyser -p "and now the tests" -c` with one more task. `--no-save` leaves nothing to carry on with.
- **A fault in keyser itself.** The conversation is saved, and the details are written to a file under
  `~/.keyser/logs`. They say what went wrong inside the program. Nothing is sent anywhere.

What a command prints, what is in a file and what the model writes are shown as plain text: codes in them that would
clear the screen, rename the window or fill the clipboard are taken out. In a question they are written out, such as
`\x1b`, so you see exactly what you agree to.

## Undo

`/undo` puts the whole folder back to before the agent's most recent step, including what its commands changed. Run
it again to go one step further back, `/redo` to bring a step back, and `/rewind` to return to an earlier message.
The agent is told what was undone. [Proof, undo and replay](proof.md) has the details and the limits.

## Effort

Many models can be told how hard to think. More effort gives more careful work and costs more time and tokens.

```sh
keyser effort                # pick a level for your default model, with the arrow keys
keyser effort high           # or name it
keyser --effort low "rename this variable"     # for one run
```

In a session, `/effort` does the same and the level shows beside the model in the status line.

`keyser` only offers the levels the chosen model accepts. Current Claude models take `low`, `medium`, `high`, `xhigh` and
`max`; older ones take fewer or none. OpenAI's reasoning models take `low`, `medium` and `high`, and some take more.
The lists are data, in `effortLevels` of each file under `profiles/models/`, so a new model is a one-line
change. `--effort` passes any level on as given, for a level newer than the list. A model with no effort setting
simply has none: `/effort` says so. When you switch to a model that does not take your level, `keyser` falls back to
that model's default and tells you.

With Claude Code doing the work, the level is passed to it as `claude --effort`.

## Look

![A task with a plan: the edit old beside new, and the task panel above the typing box](../../assets/layout.gif)

**Themes.** `/theme` changes the colours at once. `terminal`, the default, uses your terminal's own sixteen colours,
so it suits a light or a dark background without being told. `night`, `ember` and `ocean` bring their own colours
for a dark background, `daylight` for a light one, and `mono` uses bold and faint text only. The named themes need
a terminal that shows full colour; where it does not, the session says so and stays on `terminal`.

![The ember theme](../../assets/theme-ember.png)

**Code changes.** An edit is drawn with the old lines beside the new ones when the window is wide enough for both
sides to be read whole, and old above new otherwise. Where a line changed, the part that differs is bold and
underlined; lines the two sides share are faint. The Code changes row in `/settings` (the `diff` setting) fixes it
to `split` or `inline`.

**Task panel.** While the agent works, a panel above the typing box gathers what the conversation scrolls past:
the files changed so far with lines added and removed, where the agent is in its plan, the proof seen, and what
the session has used. It appears once there is a changed file or a plan, and in a window narrower than 64 columns
it stays the single proof line. The Task panel row in `/settings` (the `panel` setting) turns it `on`, `off` or
back to `auto`.

## Movement

While the agent works, the session shows it without taking space from the conversation:

- The working line names what is happening, with the step number and the time so far. Its spinner is blue while
  the model thinks, yellow while a command or tool runs, and magenta while your check command runs.
- Under it, the proof meter lights as evidence is seen: `failed first` when a command fails before any change,
  `changed` when a file is written, and `passes after` when a command passes after the change. If a command fails
  after the change, the last stage says so in red. It is built from what the tools returned, like the receipt.
- A light travels along the edge of the typing box. When the task ends the edge fades from green, or from red if
  it ended in an error.

`keyser config set animations off`, the Animations row in `/settings`, or the `NO_MOTION` environment variable keeps
everything still: the proof meter and the working line stay, without the movement. Movement is also off in CI and
when output is not a terminal. In the classic Windows console the spinner uses shapes every font has.
