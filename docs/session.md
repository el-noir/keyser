# The session

`ah` in a terminal opens a session: the conversation fills the screen from the top, you type at the bottom, and the
last line shows the model, the approval mode, the sandbox and what has been used so far.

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
| `/model [provider/model]` | Switch model and keep the conversation. Without a name it lists what the provider serves |
| `/mode [ask\|auto-edit\|full-auto]` | Choose when the agent asks |
| `/new` | Start a new conversation. The current one stays saved |
| `/resume` | Continue an earlier conversation from this folder |
| `/undo` | Put back the files the agent changed in its last step |
| `/diff` | Show what has changed in this folder, from git |
| `/cost` | Show tokens and cost so far |
| `/init` | Have the agent write `AGENTS.md` for this project |
| `/quit` | Leave. `ah -c` continues where you stopped |

## When the agent asks

| Mode | Edits to files | Commands |
| --- | --- | --- |
| `ask` | Asks | Asks |
| `auto-edit` (default) | Runs | Runs inside the [sandbox](sandbox.md). Asks where the system has none |
| `full-auto` | Runs | Runs |

Reading and searching never ask. When asked, you can say yes, yes for that tool until the session ends, no, or no with a
note telling the agent what to do instead. Set your usual mode with `ah config set approvals <mode>`, or for one session
with `--approvals <mode>`. A project's own settings file can only make this stricter.

`ah -p`, `ah run` and the line-by-line session (`--plain`, or when input or output is piped) never ask: they are for
scripts and rely on the sandbox alone.

## Undo

`/undo` restores the files the agent wrote or edited in its most recent step, and removes files it created there. Run
it again to go one step further back. The agent is told what was undone. Changes made by commands the agent ran are
not tracked, so use git for those.
