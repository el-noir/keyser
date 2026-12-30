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
| Ctrl+C | Clear what you typed. Twice on an empty line quits |

You can type while the agent works. A message sent then reaches it before its next step, without stopping it.

## Commands

| Command | What it does |
| --- | --- |
| `/help` | Show the commands and keys |
| `/model [provider/model]` | Choose the model for this session and keep the conversation (`keyser model` outside a session sets your default). Without a name it lists every model you can use now, from each provider you are signed in to; type to narrow the list. For Claude Code it offers the family names and exact versions |
| `/permissions` | Turn asking on or off, save that as your default, and manage commands you always allow |
| `/effort [level]` | Choose how hard the model thinks, from the levels this model accepts. Saved as your default |
| `/settings` | Every setting in one list: model, effort, asking, web, sandbox, code checks |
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
| Edit freely (`auto-edit`, the default) | Runs | Runs inside the [sandbox](sandbox.md). Asks where the system has none, which includes Windows |
| Never ask (`full-auto`) | Runs | Runs |

Reading and searching files never ask. Reading a web page asks once per site; see [The web](web.md). Shift+Tab steps through the three for the current session, and the footer always
shows which one is on.

When the agent does ask, you can answer:

- **Yes** (`y`).
- **Yes, and always allow this command** (`a`). The command's start, such as `git status` or `bun test`, is saved to
  `~/.keyser/allowed-commands.json` and never asks again, in any session. A command with `;`, `&&`, a pipe, a redirect or
  a substitution always asks, so an allowed start cannot carry a second command along.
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

`--gate` turns on a lighter rule with no command: the agent is sent back once if it changed files and then ran nothing,
or if its last command failed. `--no-gate` turns the check off for one run. It is off unless you set it.

## Long sessions

A model can only read so much at once. When a conversation nears that limit, `keyser` has the model write notes on the work
so far (what you asked, what was done, what was learned, what is next) and carries on from the notes in place of the full
history. A line in the session says when this happens, and `keyser run` does the same. Your project's `AGENTS.md` is kept
word for word. `/compact` does it on request, which also makes each later step cheaper.

The limit comes from the model's profile (`contextWindow`). For a model whose limit `keyser` does not know, the notes are
written the first time the provider refuses a request as too long, and the request is sent again.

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
The lists are data, in `effortLevels` of each file under `packages/core/profiles/`, so a new model is a one-line
change. `--effort` passes any level on as given, for a level newer than the list. A model with no effort setting
simply has none: `/effort` says so. When you switch to a model that does not take your level, `keyser` falls back to
that model's default and tells you.

With Claude Code doing the work, the level is passed to it as `claude --effort`.

