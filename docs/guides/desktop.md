# The desktop app

Keyser in a window, for Windows, macOS and Linux. It is the same agent as the terminal's, and shares its keys, settings
and conversations, so you can start something in one and carry on in the other.

The app is a beta.

## Install

| System | File |
| --- | --- |
| Windows, 64-bit | [keyser-desktop-windows-x64.exe](https://github.com/el-noir/keyser/releases/latest/download/keyser-desktop-windows-x64.exe) |
| Mac with Apple silicon | [keyser-desktop-mac-arm64.dmg](https://github.com/el-noir/keyser/releases/latest/download/keyser-desktop-mac-arm64.dmg) |
| Linux, 64-bit | [keyser-desktop-linux-x86_64.AppImage](https://github.com/el-noir/keyser/releases/latest/download/keyser-desktop-linux-x86_64.AppImage) |

It carries its own copy of Keyser, so the terminal version is not needed, and the two can be installed side by side. To
update, install the newer file over it.

The files are not signed with a paid certificate, so each system asks once before the first start:

- **Windows** shows "Windows protected your PC". Choose **More info**, then **Run anyway**. The app installs for you
  alone and opens.
- **macOS**: open the `.dmg` and drag Keyser into Applications. Open it once and close the message, then go to System
  Settings, Privacy & Security, and choose **Open Anyway**.
- **Linux**: allow the file to run with `chmod +x keyser-desktop-linux-x86_64.AppImage`, then open it.

`SHA256SUMS` on the [release page](https://github.com/el-noir/keyser/releases/latest) has the checksum of each file.

## The window

| Part | What it does |
| --- | --- |
| Tabs along the top | One chat each. A turning ring means it is working, a yellow dot that it waits for your answer |
| The chat | Your messages, each step as it happens, the answer, what changed and what shows that it works |
| Files | The project's folders. Changed files are yellow with an M, new ones green with an A. Right-click for more |
| Terminal | Your own shell in the project folder |
| Browser | A web page beside your code. It offers the address when a terminal starts a local server. The agent's own browser works here too, where you can watch it and [take over](browser.md#in-the-desktop-app) |
| Changes | Every difference from the last commit |
| History | Each message you sent, as a point to go back to, files included |

Drag a pane's tab to move it, split the area or put panes together. Each project remembers what was open. Terminals are
not brought back.

## Watching Keyser work

While Keyser works, the chat shows it as it happens:

- Each step arrives as a line with a coloured mark: blue for reading and searching, green for changing files, violet
  for commands, teal for the web and the browser.
- Under the steps a live view says what Keyser is doing this moment. A change is written out line by line, and a
  command shows what it printed when it ends.
- A strip under "Working" shows where the time went. The grey pieces are the model thinking, the coloured ones are
  steps. Point at a piece to see which step it was and how long it took; the step lights up in the list.
- When the work is over, **Replay** beside the strip plays it again: the live view comes back and walks through the
  steps one by one, with each change written out as it was. It only shows what happened. Nothing is run again.
- With **Following** on, the file Keyser is reading or editing is marked in the files list, and a file it changes
  opens beside the chat with the change marked. Click **Following** on the live view to turn that off.
- A small window can show the same thing above your other apps. It comes up by itself while Keyser works and its
  own window is closed, made small or behind another app: the step under way, the last lines written, and a question
  when one waits for you. **Open Keyser** on it brings the main window back to that chat. The button beside
  **Following** opens it by hand, and Settings > Look turns it off.
- When Keyser asks before a command or a site, the small window shows all of it with **Yes** and **No**, and your
  answer there counts. If the command is too long to read in full, or the question is about a change to a file, it
  offers **Answer in Keyser** and nothing else.
- **Show the small window** in the search box (Ctrl+K) brings it up at any time. With nothing running it has a box to
  type in, and what you type there is sent in the chat that is in front.
- With several chats at work it shows one and says how many more there are. Press that count to see the next one.
  A chat with a question for you is always shown first.
- In the main window, the search box (Ctrl+K) lists the other chats at work first, with what each is doing.

**Settings > Look** has the accent colour, how much moves in the window (full, calm or off), and the same Follow
switch. These are kept on this computer.
On a computer that draws windows without a graphics card, movement starts at calm, because movement that never ends
costs processor time there. You can still choose full.

## The first start

The first time, the whole window walks you through three steps, listed down the left side. A finished step shows what
you chose, and you can click it to change it.

1. **Connect a model.** Keyser is the agent; the model that answers comes from an account you already have. What
   already works on this computer is listed first, then plans you sign in to with your browser, then providers that
   take an API key. After that you choose a model. The ones most people use for coding are on top, and Keyser sends
   the one you pick a short test message so you know it answers. If the test fails you can try again, pick another, or
   keep the model anyway.
2. **Open a project.** A folder with your code, or an empty one to start something new.
3. **Give it a first task.** Pick one of the suggestions to see Keyser work, or type your own.

If Keyser in the terminal is already set up, none of this is asked: the app uses the same model and keys.

## Signing in

The first start, and **Settings > Model > Change**, let you pick who answers. You can paste an API key, or sign in with a
plan in your browser:

- **ChatGPT plan**: the browser opens, you approve, and it finishes on its own.
- **Claude plan**: the browser opens, you approve, and you paste back the code Anthropic shows. This is Keyser's own
  sign-in, the same as `keyser login claude` in the terminal. Anthropic's terms do not allow signing in to a Claude plan
  from programs other than its own, and an account that does so can be limited; an API key (the "Anthropic (Claude)" entry)
  carries no such risk.

A plan you sign in to here works in the terminal too, and the other way round. Sign out again under **Settings**.

## Keys

| Key | What it does |
| --- | --- |
| Enter, Shift+Enter | Send, or start a new line |
| `@` | Name a file in your message |
| Esc | Stop the work, or answer no to a question |
| Ctrl+T, Ctrl+W | Open a chat, close the pane or chat you are in |
| Ctrl+K, Ctrl+P | Search: a few letters find a file, an open chat, or something the app can do |
| Ctrl+S | Save the file you are editing |
| Ctrl+B | Show or hide the files |
| Ctrl+` | Open a terminal |
| Ctrl+, | Settings |

On a Mac, use Command instead of Ctrl.

## What runs behind it

- Each open chat is a `keyser` program of its own, started when you first look at its tab. Chats can work side by side.
- Closing a tab, the window or the app stops the work in it. The conversation is kept.
- The app never decides what the agent may do. When to ask, the [sandbox](../reference/sandbox.md) and undo are the
  program's own, as in [the session](session.md).
- Pages in the browser pane run apart from the app. They cannot reach your files, your keys or the agent.

## Build it yourself

With [Bun](https://bun.sh) and Node 22 or newer, for the system you are on:

```sh
git clone https://github.com/el-noir/keyser
cd keyser && bun install
cd apps/desktop && bun install
node node_modules/electron/install.js
bun run dist        # the installer is written to apps/desktop/dist/
```

## A sign-in found in Claude Code

If Claude Code is installed and signed in on the computer, Keyser can use that sign-in for the Claude plan, so nothing
opens in your browser. The app says so when you choose the Claude plan, and offers **Sign in with a different account**,
which opens the browser. Your own sign-in is then used instead; signing out of it in Settings goes back to the one that
was found. Keyser never changes or removes Claude Code's own sign-in.

## The keyser command in your terminal

One download gives you both. The Windows installer also puts the `keyser` command in
`%LOCALAPPDATA%\Programs\keyser` and on your PATH, the same place the terminal installer uses, and removing the app
takes away what it added. On a Mac and on Linux the app puts it in `~/.local/bin` the first time it starts. If a
`keyser` is already there and is the same version or newer, it is left alone. Settings shows where the command is, the
line to add when your shell does not look in that folder, and a button to remove it.

## Closing the window while Keyser works

Closing the window does not have to stop the work. When Keyser is busy and you close the window, it asks:

- **Keep working**: the window goes away and Keyser carries on. A Keyser icon stays by the clock on Windows, in the
  menu bar on a Mac, and in the tray on Linux where the desktop has one. It says what Keyser is doing, opens the
  window again, and has **Stop the work** and **Quit Keyser**. Starting Keyser again also brings the window back.
- **Stop the work and close**: Keyser stops. The conversation is kept, so you can carry on later.

Tick "Do this every time" to stop being asked, or choose in Settings under "In the background".

While the window is closed:

- When the work is done you get a notification. Click it to open the chat.
- When Keyser has a question, or needs your yes for a command or a change, you get a notification and the work waits
  for you. Nothing is run that you would have been asked about.
- The chat, the open files, the terminals and the browser pane stay as they were, because the window is only hidden.
- The computer does not go to sleep in the middle of the work. The screen may still turn off.

- A phone you connected still reaches Keyser. See [Keyser from your phone](phone.md).

With nothing going on, closing the window closes Keyser as before. Quitting Keyser while it works asks first, because
that does stop the work.

If the computer is shut down or Keyser is ended in the middle of the work, what was done up to then is saved. The next
time you open the project, the chat says the work was cut off and offers **Carry on**.

## Updates

When a newer version is out, an **Update** button appears at the side, above Settings, and in Settings under
"Updates and the terminal". Keyser downloads the new version, checks it against the release's checksums and then:

- on Windows, runs the new installer, which also updates the `keyser` command and opens the app again;
- on Linux, replaces the AppImage and starts it again;
- on a Mac, opens the downloaded disk image for you to drag onto Applications, because the app is not signed.

If Keyser is working when you press Update, you can choose **Update when the work is done**, and the update starts by
itself once it is. **Update now** stops the work, and Keyser offers to carry on with it when it is back.

Keyser looks for a new version once a day. It does not look in private mode. In the terminal, `keyser update` does the
same for the terminal version, and a session says in one line when a newer version is out.
