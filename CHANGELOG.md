# Changelog

## Unreleased

- Desktop app: while Settings are open, the side strip marks only Settings, and pressing Files, Terminal or another item there leaves Settings and shows that thing instead of closing it out of sight.
- A chat of the desktop app that went back to an earlier message and was closed before the next one can be opened again.
- Words typed into a permission question, and half an answer that a crash left while you typed more, are still there
  when the conversation is opened again.
- When an answer breaks off and is asked for again while you typed something, its first try no longer stays on the screen.
  After a crash the newest try is shown, and not the one before it.
- What you type while the agent works is on the disk at once, with the answer as far as it was on the screen then. Typed
  in the moment in which the work ends with an error, it is no longer lost when Keyser is closed or killed after that.
- When the engine behind a chat is lost twice in a row, its last step no longer looks as if it were still running.
- Stop at a permission question ends the work also when the agent had more questions ready.
- The newest Claude models (Opus and Sonnet from 5.5, Fable) say between their steps what they found and what comes next.
  Keyser did not ask for these notes, so long work was silent. Now it shows them.
- The replay page shows where an answer was lost and asked for again.
- On a busy computer the desktop app could lose the last steps of a chat when its engine was killed, because one slow
  save put off the next ones. Only long conversations are saved less often now.
- A provider with an address of its own that refuses your key is named in the message, and not taken for Anthropic.
- A model on your own computer that writes its tool calls into the answer as text, as Qwen 2.5 Coder often does through
  Ollama, now gets them carried out. Before, the call was shown and nothing happened.
- A saved conversation goes on after an update of Keyser, a change of its settings or another sign-in. Anthropic's newest
  models and OpenAI refuse the model's earlier thoughts then, and the conversation is carried on without them.
- A connected tool server (MCP) that ended is started again when it is next needed, one that was started anew is greeted
  anew, and tools it adds later are found. Before, it was lost for the rest of the session.
- Tool servers and language servers no longer stay behind when Keyser ends. Pressing stop while one starts ends the wait,
  and the tool is then not run.
- A language server that says nothing holds up one edit for a few seconds, no longer each of them for a minute. It also
  hears what commands changed in files it has open, and an error that a command mended is no longer shown.
- A sign-in server that does not answer no longer holds up the work for good, and two programs that renew the same
  sign-in at once no longer get in each other's way.
- In the desktop app a terminal starts at the size it keeps, so the first lines of its output are not drawn over.
- With a model on your own computer, Keyser asks Ollama, LM Studio, llama.cpp or vLLM how much the model can read at
  once. Ollama often starts with very little, and older versions cut a longer conversation off without a word. Now a
  summary is written in time, and where there is too little room to work at all, Keyser says how to get more.
- Models that think between tool calls, such as DeepSeek, gpt-oss, Kimi and GLM, get their own thoughts back, and no
  longer begin to think anew at every step. DeepSeek's thinking models refused the second step without them.
- The agent knows from the start which files and scripts a project has, so it gets to work in fewer steps. Names that git
  leaves out are left out here too.
- After a summary of a long conversation your last request is still there word for word, with what you typed while the
  agent worked, and so is what was remembered. A second summary keeps the notes of the first.
- An exported conversation shows what you typed, without the project's instructions in front.
- What you typed while the agent worked is kept when you then stop it and close the conversation.
- `keyser overnight` goes on when you close the terminal, on Linux and macOS. `keyser overnight stop` stops it.
  Neither takes another program, or the run of another folder, for its own any more.
- `keyser -p` and `keyser run` save their conversation, so one that was cut off can be carried on with: `keyser -c`, or
  `keyser -p "..." -c`. `--no-save` turns that off for one task.
- When you interrupt a command, the agent sees what it had printed so far, and what it had not started.
- A command that never stops printing no longer fills the disk, and a full disk no longer loses a command's output.
- A full disk no longer leaves a file empty or half written when the agent changes it.
- The agent does not replace a file that you changed after it last read it. It reads it again first.
- An edit works when only the spacing differs from the file, such as spaces where the file has tabs, and the file's own
  spacing is kept. Before, the agent had to read the file again and retry.
- Files in older kinds of text, and the two-byte files of Windows PowerShell, can be read and changed without damage.
- Small mistakes in a model's tool calls, such as a line break inside a text or a number in quotes, no longer cost a
  round. Arguments that cannot be read at all no longer end the task on strict servers.
- A conversation held in private mode is carried on in private mode, also when you forget the flag.
- A model that answers with nothing is asked up to three more times, and a task that ends that way is never called done.
- In the desktop app, work goes on by itself when one of the programs behind the window is lost. Work that was cut off
  is offered again in its chat.
- A window of the desktop app that crashes or hangs comes back with its chats, tabs, unsent words and unsaved edits.
- Stop in the desktop app works even when the agent itself hangs.
- Thousands of steps no longer slow the desktop app's window down, and a folder with hundreds of thousands of files
  opens without freezing it.
- A file saved in the desktop app's editor is never left empty or half written by a full disk, and a file in an older
  kind of text is no longer damaged by saving it.
- Damaged settings or keys no longer keep you out of the desktop app. They are put aside, and the app says so.
- A terminal in the desktop app no longer loses part of what a fast program prints.
- A project opens in one window only. Opening it again brings that window to the front.
- Undo keeps working after Keyser was stopped in the middle of recording a step.
- A chat that had to be started again keeps its own choice of when to ask. Settings and keys are replaced in one go, so
  two Keysers at work at once never read half of them.
- A session in the terminal is saved when you send a message and after every step. After a closed window, a restart or a
  crash, `keyser` says what was cut off and offers to carry on with it.
- However Keyser ends, the commands and background jobs it started end with it, and the terminal is left as it was.
- The same conversation open in two windows becomes two conversations, and neither loses a word.
- A full disk, a folder that may not be written, or a damaged conversation file no longer stops the work. Keyser says so
  once and goes on.
- What a command prints, what is in a file and what the model writes is shown as plain text, and can no longer act on
  your terminal.
- Long sessions stay quick to type in, and the list of conversations opens at once, however long they are.
- The session works in a window of any width.
- A background job that never stops printing is stopped before it fills the disk, and the agent is told.
- Keyser carries on when the connection drops, the provider is overloaded, or the model goes quiet in the middle of an
  answer. The half answer is taken back and asked for again, and one line says what happened and when the next try is.
  Close your laptop in the middle of a task, and the task carries on when you open it.
- When a provider says how long to wait, Keyser waits that long and tells you. Stop ends the wait at once.
- An empty answer from the model is no longer taken for finished work.
- A file is never written from a change that arrived only in part.
- Slow models on your own computer are no longer cut off after two minutes.
- A long conversation can still be summarised when the first try at it failed.
- The desktop app's small window can answer for you. When Keyser asks before a command or a site and the whole of it
  fits in the small window, Yes and No are right there, so you need not go back to Keyser. A change to a file still
  has to be looked at in the main window.
- In the desktop app, work that is over can be played again. **Replay** beside the time strip walks through the steps
  one by one in the live view, with each change written out as it was. Nothing is run a second time. Pointing at a
  piece of the time strip lights the step it stands for.
- With the desktop app's window closed or made small, its page could now and then stop taking in what the agent
  sent until the window was shown again, so a question asked meanwhile could not be answered from the small window.
  The page now stays awake while out of sight, and holds all movement still there so that nothing is drawn unseen.
- When finished work was proved by a check that could fail, the small window says **Proved** beside what was changed.
- Turned to another chat, the small window's words and lines slide in anew, so the change is seen and not only read.
- When work is over, the small window says what came of it: how the answer opens, and how many files and lines were
  changed. It used to repeat what you had asked.
- The desktop app's search box (Ctrl+K) lists the other chats that are at work first, each with what it is doing now
  or that it waits for your answer. Picking one goes to it.
- In the small window, the count of other chats at work is a button. It turns the window to the next chat at work,
  and round again, so each can be looked at without going back to Keyser. A question still comes before everything.
- The light that runs over "Working" in the desktop app is drawn without painting the page again for it.
- The phone page no longer sits on "Connecting" after it is opened again. A computer that answered before the page
  had finished its first drawing was not noticed, so the page stayed as it was with the connection made.
- With several chats at work, the small window says how many more there are beside the one it shows, and a question
  in any of them comes up in it.
- Words typed in the small window always go to the chat named under its box, are kept while that chat is still
  opening, and are not sent twice. What is half typed stays when Keyser shows something else in between. The small
  window remembers where it was left on Linux too, and closing it closes it for every Keyser window.
- The phone page has the desktop app's new look: darker surfaces, the warm accent on what can be pressed and on
  questions, and chats and answers that slide in.
- The small window can be shown at any time: **Show the small window** in the search box (Ctrl+K). With nothing
  running it has a box of its own, so the next piece of work can be asked for without going back to Keyser.
- The small window is steadier. It comes and goes by whether Keyser's window can really be seen, not by what the
  system last said about it, and it shows a question even when the hidden window is slow to report one.
- The desktop app has a small window that stays above other apps and shows what Keyser is doing: the step under way,
  the lines being written, a question that waits for you. It comes up by itself while Keyser works and its own window
  is closed, made small or behind another app, and goes when you come back. The button on the live view opens it by
  hand. Settings > Look turns it off.
- On a computer that draws windows without a graphics card, the desktop app starts with movement set to Calm, because
  movement that never ends costs processor time there. Settings > Look changes it. Calm and Off now stop every loop.
- More of the desktop app moves: panels arrive one after another, a light runs up the chat when the work ends, and a
  new accent or theme spreads out from where you picked it.
- The desktop app has a new look. The chat, the panes and the files each float on a panel of their own, and one
  accent colour marks what is alive in the window. Settings > Look has six accents, and a choice of how much moves:
  full, calm or off.
- The desktop app shows Keyser working as it happens. A live view under the steps says what it is doing this moment,
  writes out a change line by line and shows what a command printed. Each kind of step has a colour of its own, and a
  strip under "Working" shows where the time went: the model, or the steps.
- Follow Keyser's work: the file it is reading or editing is marked in the files list, and a file it changes opens
  beside the chat with the change marked. The "Following" button on the live view, or Settings > Look, turns it off.
- An empty chat in the desktop app offers three things to start with.
- The desktop app keeps working when you close its window. Closing while Keyser is busy asks whether to keep
  working or stop. If it keeps working, a Keyser icon by the clock (the menu bar on a Mac) shows what it is doing,
  opens the window again and can stop the work. You get a notification when the work is done, and when Keyser has a
  question or needs your yes, which it waits for. The chat, files, terminals and browser pane are as you left them.
  Settings has the choice under "In the background".
- The computer does not go to sleep while the desktop app is working.
- Work that was cut off, as when the computer is shut down, is offered again the next time you open the project.
- An update asked for in the middle of work can wait until the work is done.
- Keyser from your phone. In the desktop app, **Phone** shows a code to scan. The phone then shows every open chat,
  what the agent is doing, and its questions, which you can answer there. You can also send a message and stop the
  work. It works on your own Wi-Fi with nothing in between, is off until you turn it on, needs your yes on the
  computer for each new phone, and seals everything it sends. See [the guide](docs/guides/phone.md).
- `keyser serve hub` runs conversations for apps and keeps them going while no screen is attached. More than one
  screen can watch and steer the same conversation.
- Fewer repeated questions before commands. A line that chains commands, such as `cd app && npm test`, can now be
  allowed from now on, and runs without a question once each command on it is allowed. Before, such a line asked
  every time.
- With asking turned off, nothing is asked. Before, on a system with no sandbox, every command after the agent had
  read from the web asked again. The warning shown when you turn asking off now says what that leaves open.
- The desktop app keeps the "when to ask" choice for the chats you open afterwards, and for the terminal.
- An allowed command no longer lets PowerShell brackets or braces carry a second command along.
- In the desktop app the agent's browser is the Browser panel. You watch it open pages, click and type, you can use
  the page yourself, and **Take over** makes the agent wait until you hand the page back, for instance after you have
  signed in somewhere. The agent's pages keep their own sign-ins, apart from the pages you open yourself. In the
  terminal the browser is as before: the Chrome or Edge on your computer, without a window.
- A screenshot the agent takes shows as a picture in the conversation, and opens larger when you click it. So does
  any other picture a step returns.
- In the desktop app the agent knows it is in the app and not in a terminal.
- The browser finds a field by the words of its label.

## 0.7.0

- `keyser update` replaces the program with the newest release, checked against the release's checksums. `keyser update --check` only says whether there is one.
- A session in the terminal says in one line when a newer version is out. It asks once a day, and never in private mode, in CI, or with `KEYSER_NO_UPDATE_CHECK=1`.
- The desktop app shows an Update button at the side and in Settings when a newer version is out. On Windows it runs the new installer, on Linux it replaces the AppImage, and on a Mac it downloads the disk image and opens it.
- Installing the desktop app also gives you the `keyser` command in your terminal. On Windows the installer puts it on your PATH and removing the app takes it away again; on a Mac and Linux the app puts it in `~/.local/bin`. A `keyser` that is already there and as new is left alone.
- When the app uses a Claude sign-in it found in Claude Code, it now says so, and you can sign in with a different account instead.
- Faster, most of all on Windows. Without ripgrep installed, a search of the project now asks git for the files and
  reads several at a time, which leaves ignored folders such as build output alone. The folder is recorded for undo
  while the model is already being asked, not before, and a folder that has not changed is not recorded twice. A
  message that changes nothing no longer builds a receipt.
- The desktop app says what is going on while there is nothing to show yet: waiting for the model, thinking, or
  writing a file or a command.
- Claude Opus 5.5 and 5.6 and Claude Sonnet 5.6 run at their own default effort, medium, when you have chosen none.
  Before, Keyser asked for high. Choose another with `keyser effort`, `/effort` or the app's effort menu.
- The finish check no longer sends the agent back over an edit to documentation alone, where nothing can be run.
- `bun scripts/measure-latency.ts` shows what Keyser itself adds to each step, and where the time went in a past
  session.
- The desktop app's first start is a guided setup: connect a model, open a project, give it a first task. The model
  now comes before the folder, what already works on your computer is listed first, the models most people use are
  offered on top, and a model that fails its test message can be tried again or kept. The first task you pick is sent
  for you.
- Desktop app fixes. Closing the app while Keyser is working, or right after an answer, no longer forgets which
  chats were open. An answer that is stopped half written, by Stop or by closing, stays in the conversation as far
  as it got. Work is saved as it goes, so a chat whose program stops can be opened again with "Try again" instead
  of starting empty. A chat begun in the line-by-line terminal and carried on in the app keeps the messages typed
  in the terminal. A chat's tab takes its name from the first message at once. Two answers in a row no longer run
  together. Renaming a file in the tree keeps its tab open, with what was typed in it. A remembered chat that is no
  longer saved says so in plain words.

## 0.6.0

- The desktop app can sign in with a ChatGPT or Claude plan, not only with an API key. The first screen and
  Settings offer both beside the keys; each opens your browser and uses Keyser's own engine, saving to the same
  places the terminal does, so a sign-in made in one serves the other. A Claude plan asks you to paste back the code
  it shows, with a note about Anthropic's terms, as `keyser login claude` does; a ChatGPT plan finishes on its own.
- The desktop app has one search box (Ctrl+K, or the button in the top bar) that finds a file, an open chat, or
  something the app can do. Controls say what they are and show their keys when the pointer rests on them, pane tabs
  show which one is selected, the files show the git branch, and the Changes button counts changed files. Settings
  are grouped, with switches and a list of keys.

## 0.5.0

- A desktop app for Windows, macOS and Linux, as a beta: chats in tabs, with files, an editor, terminals, a browser,
  your changes and the history side by side. It uses the same keys, settings and conversations as the terminal, and
  carries its own copy of Keyser, so nothing else has to be installed. Pick `keyser-desktop-windows-x64.exe` for
  Windows, `keyser-desktop-mac-arm64.dmg` for a Mac with Apple silicon, or `keyser-desktop-linux-x86_64.AppImage` for
  Linux. [The guide](https://github.com/el-noir/keyser/blob/main/docs/guides/desktop.md) covers the first start.
- `keyser serve`, which lets an app drive the agent over standard input and output.

## 0.4.0

- Security testing: proof by callback, for flaws that never show in the response (blind injection, server-side
  request forgery, blind cross-site scripting). Keyser runs its own listener, puts a fresh address into each run
  of a proof where the finding says `{{CALLBACK}}`, and confirms only if the target calls during both proof runs
  and not during the control. Under the lock the agent's own commands cannot reach the listener, so it cannot
  fake the call. `keyser scope set --callback <address>` says where targets can reach your machine.
- Private mode, for code that must not leave your machine: `keyser --private`, or `keyser config set private on`.
  The model must run on this machine (Ollama, LM Studio), the web, the browser and MCP servers are off, commands
  run with no network, and every request Keyser itself makes is checked. A run ends by saying where its requests
  went and that nothing went anywhere else. Where no sandbox can hold commands (Windows), every command waits for
  your yes, and private mode will not start with nobody watching.
- Memory: Keyser keeps short notes between sessions, about the project and about how you like things done, in
  two plain files you can read and edit. The agent saves them with a `remember` tool and says so each time;
  `keyser memory`, `/memory` and `/remember` are your own way in. Secrets are refused, and a note written after
  the session read from the web waits for your yes. `--no-memory` and `keyser config set memory off` turn it off.
- Plain words, for people who do not write code: `keyser config set words plain`, `--words plain` or `/words`.
  The agent writes in everyday words, each command is explained before you are asked about it (looked up from
  the command itself, not taken from the model, with deleting, forced pushes and the like called out), and the
  receipt says in plain words what was shown and what was not.
- Worker agents: the agent can hand independent parts of a job to up to four workers that run side by side, each
  editing and running commands in its own copy of the project. Their changes are brought back file by file;
  changes to the same file in different lines are combined, and a clash is reported and never overwritten.
- The finish check is on by default. When the agent changes files and then runs nothing, or its last command
  failed, it is sent back once before it may call the work done. A `check` command still replaces the built-in
  rule, `--no-gate` turns it off for one run, and `keyser config set gate off` turns it off for good.
- `keyser overnight tasks.md` works through a list of tasks with nobody watching. A task that fails is put back
  and tried again, a provider's limit is waited out, a task that hangs is stopped, and the budget for the night
  is kept. After a restart, `keyser overnight` carries on where it stopped. A step your permission setting would
  ask about is refused, not taken. The report has a receipt for each finished task.
- Shared receipts carry a badge: `keyser receipt --md` and the replay page show "Proved by Keyser" for work
  proved test-first and "Checked by Keyser" for work that passed a check. Unproved work gets none.
- The repository is laid out in more, smaller parts: web, browser, language servers, MCP and security testing are
  packages of their own; model profiles, themes and pictures are folders at the root (`profiles/`, `themes/`,
  `assets/`); the docs are grouped into guides, reference and architecture. Nothing changes for users.
- Five skills now come with Keyser and need no setup: `code-review`, `commit-message`, `debugging`,
  `release-notes` and `security-review`. `keyser skills` lists them, and a skill of your own with the same name
  replaces one. They live in `skills/`, where new ones can be contributed.
- Editor help for Keyser's files: `schemas/` has JSON schemas for `config.json`, `mcp.json` and `providers.json`.
  A `"$schema"` line at the top of a file is now accepted, and `keyser config set` keeps it.
- `docker/` builds a container image that runs Keyser with one project folder and nothing else of your machine.
- `.devcontainer/` opens the repository ready to work on, with the right Bun and the tools the tests need.
- `tests/` holds tests that run the real `keyser` command the way a person does, with a stand-in model.
- New `ROADMAP.md` and `SUPPORT.md`.

## 0.3.0

- No turn limit in a session you are watching; the old limit of 200 model calls a message is gone. Unattended
  runs (`keyser run`) stop at 1000. The `turns` setting, the Turn limit row in `/settings` and `--max-turns`
  change it, and `off` means no limit.
- A run that repeats the same step with the same result is told once and then stopped, so a run without a limit
  cannot spend without end.
- Themes: `/theme` and the `theme` setting choose between your terminal's own colours, `night`, `ember`, `ocean`,
  `daylight` and `mono`.
- Edits are drawn old beside new when the window is wide enough, with the changed part of each line marked. The
  `diff` setting fixes it to `split` or `inline`.
- A task panel above the typing box shows the files changed, the plan, the proof and what the session has used
  while the agent works. The `panel` setting turns it on, off or back to auto.
- First-time setup is one screen with a rail of steps, a way back from every step, a key that is checked before
  it is saved, failures explained by what to do next, and a first task to start on.
- Windows: commands now run with a write-restricted token, so they can write only in the project folder and
  their own temp folder. This is used when commands run in PowerShell; with Git Bash, turn it on with
  `keyser config set sandbox on`. The network is not blocked there.
- `keyser best` tries a task several ways side by side, each in its own copy of the folder, and keeps the
  attempt with the strongest proof.
- A budget for each task: `keyser config set budget`, `--budget` and `/budget`. The agent is told to wrap up
  near the limit and is stopped at it.
- The session moves, and the movement tells you something: a proof meter lights as a test fails first, the code
  changes and the test passes; the working line shows the phase, step and time; a light travels along the typing
  box while the agent works and fades green or red when it ends; the receipt stamps in. `animations` set to `off`,
  or `NO_MOTION`, keeps everything still.

## 0.2.0

- A proof receipt after every task that changed files, built from the trace: what changed, and which command
  failed before the change and passed after it. `keyser receipt` prints it, also as Markdown or JSON.
- `keyser fix`, `/fix` and `--fail-first`: a bug fix is accepted only when a test was seen failing first.
- `/undo` now covers the whole folder, including what commands changed. `/redo` and `/rewind` are new.
- `keyser replay` and `/replay` save a session as one web page that plays it back.
- Security engagements for authorised testing: `keyser scope` holds sessions to the targets you name, findings
  are confirmed by re-running their proof against a control, and `keyser report` and `keyser evidence` write up
  and check what was sent. See `docs/security-testing.md`.

## 0.1.0

The greatest trick an agent ever pulled was making your bugs disappear.

The first release, and an early one.

### What is in it

- A full-screen terminal session with a transcript, tool cards with diffs, slash commands, arrow-key lists, undo
  of file changes, and a permission question before commands that no sandbox can hold.
- A first-run setup that asks for a provider, a key and a default model.
- Providers: Anthropic, OpenAI, Gemini, OpenRouter and any OpenAI-compatible endpoint with an API key; sign-in with
  a ChatGPT plan; Claude through an installed Claude Code.
- Per-model profiles, an effort setting that offers only the levels the chosen model takes, and a model list.
- Tools: read, write, edit, search and shell; web search and page reading; background commands; task lists;
  questions to the user; MCP servers and skills; a browser on the Chrome or Edge already installed; type errors
  after edits through language servers; helper agents.
- A sandbox for commands on Linux (bubblewrap) and macOS (sandbox-exec), on by default.
- A completion gate that can run your check command before the agent is allowed to say it is done.
- One-file programs for Linux, macOS and Windows with installers that verify checksums.
- The measuring rig in `rig/`, which scores this agent and others on the same tasks.

`keyser login claude` signs in with a Claude plan. Anthropic's terms do not allow that from programs other than its
own, and an account that does so can be limited. An API key carries no such risk.
