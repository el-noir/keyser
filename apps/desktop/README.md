# Keyser for desktop

An Electron app around the `keyser` program. What it does for the person using it is in
[docs/guides/desktop.md](../../docs/guides/desktop.md).

```sh
bun install                              # here, after `bun install` at the root
node node_modules/electron/install.js    # fetches Electron itself
bun run dev                              # the app, reloading as you edit
bun run check                            # types, unit tests, build
bun run test:app                         # drives the built app; under xvfb-run on Linux without a screen
bun run soak                             # a long day's work in a minute or two, measured (see below)
bun run dist                             # an installer for this system, in dist/
```

## Layout

| Folder | What it holds |
| --- | --- |
| `src/main/` | The process that may touch the computer: windows, the engine, files, git, terminals. `hub.ts` is the one `keyser serve hub` that runs every chat; `background.ts` is Keyser with its window closed (icon by the clock, notifications) |
| `src/preload/` | The one bridge between the page and that process |
| `src/shared/` | The types of what crosses the bridge |
| `src/renderer/features/` | The page, one folder for each part a person would name: chat, files, editor, terminal, browser, changes, history, settings, setup, start, and the shell around them |
| `src/renderer/state/` | What the features share. `transcript.ts` turns the engine's events into a conversation |
| `src/renderer/components/`, `lib/`, `styles/` | Parts, helpers and colours used by several features |
| `test/unit/` | Rules that need no window |
| `test/app/` | The real app, a real engine and a stand-in model |
| `build/`, `scripts/` | The icon, and the step that compiles the engine into the installer |

## When something goes wrong

Every program behind the window can be lost or hang, and the work must still be there. Who sees to what:

| What is lost | What happens | Where |
| --- | --- | --- |
| A chat's program | The hub starts it again from what was saved, once a minute at most, and the chat offers to carry on | `packages/cli/src/serve/hub.ts` |
| The hub | The app starts another and opens every chat in it again. Windows keep the names they know their chats by | `src/main/hub.ts` |
| A program that hangs | It is asked for a sign of life while it owes an answer, and ended when it gives none. Stop always stops | `packages/protocol/src/calls.ts` |
| The page | It is loaded again and told what is going on. The work never was in it | `src/main/window.ts`, `Project.begin` |
| Everything at once | Chats are saved with every step, and the open tabs, panes and unsent words in `layouts.json` | `packages/cli/src/serve/beside.ts`, `src/main/layouts.ts` |
| A file | The app's own files have a spare one version older. Damaged settings and keys are put aside | `src/main/keep.ts`, `packages/cli/src/serve/damaged.ts` |

What went wrong is written to `log.txt` in the app's data folder (`~/.config/Keyser` on Linux,
`~/Library/Application Support/Keyser` on macOS, `%APPDATA%\Keyser` on Windows).

## The long soak

`bun run soak [steps] [chats]` drives the built app through one chat of 2,000 steps, a tenth of them with 200 KB of
output, and two more chats beside it. Every ten seconds it prints the memory of each program and the longest time the
window did not draw, then how long a message takes in the long chat, and how long that chat takes to open after a
restart. Run `bun run build` first, and on Linux without a screen put `xvfb-run -a` in front. Look for numbers that go
up with the steps: after the work is folded away, the window should be back near 220 MB, and no chat should pass 150 MB.

## Rules

- The agent is reached only through `keyser serve` and the types in `packages/protocol`. Nothing about how it works,
  asks or saves is written again here.
- The page gets no Node and no Electron. What it asks for is checked in `src/main/ipc.ts`, and paths go through
  `inside()` in `src/main/paths.ts`, which keeps them in the open project.
- Web pages load only in the browser pane, in a session of their own with no bridge.
- The agent's browser tool works in a page of that pane. Its commands go from `keyser serve chat` to `src/main/pages.ts`,
  which passes them to that one page and to nothing else. The page is named by the window, and only a web page of the
  window's own, in the agent's session, is accepted.
- Git is only read, with the project's own hooks and helper programs switched off.
