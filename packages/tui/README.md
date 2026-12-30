# packages/tui

The full-screen session that `keyser` opens in a terminal. It draws with
[`@earendil-works/pi-tui`](https://www.npmjs.com/package/@earendil-works/pi-tui), pinned to an exact version.

| File | What it holds |
| --- | --- |
| `src/app.ts` | The screen: transcript, composer, status line, keys, approval questions |
| `src/slash.ts` | The slash commands, one entry each |
| `src/approvals.ts` | The three approval modes and the rule for when to ask |
| `src/toolcard.ts` | How one tool call is shown, with a diff for edits |
| `src/welcome.ts`, `src/footer.ts`, `src/panel.ts` | The welcome card, the two status lines, and the bordered box both use |
| `src/prompt.ts` | Arrow-key questions for first-time setup |
| `src/theme.ts` | Colours, from the terminal's own 16 |
| `src/host.ts` | What the interface needs from the command line. It knows nothing about settings or providers itself |

User-facing description: [docs/guides/session.md](../../docs/guides/session.md).
