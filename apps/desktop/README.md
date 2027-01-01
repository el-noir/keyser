# Keyser for desktop

An Electron app around the `keyser` program. What it does for the person using it is in
[docs/guides/desktop.md](../../docs/guides/desktop.md).

```sh
bun install                              # here, after `bun install` at the root
node node_modules/electron/install.js    # fetches Electron itself
bun run dev                              # the app, reloading as you edit
bun run check                            # types, unit tests, build
bun run test:app                         # drives the built app; under xvfb-run on Linux without a screen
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
