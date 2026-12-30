# Themes

The colours of keyser's named themes, one file each. `/theme` in a session, or `keyser config set theme <name>`,
switches between them; `terminal` (your terminal's own colours) and `mono` are built in and have no file.

| Key | What it colours |
| --- | --- |
| `dim` | quiet text: hints, borders, notes |
| `accent`, `accent2` | the logo, the model name, the light on the working line |
| `red`, `green`, `yellow` | failures, successes and warnings, and removed and added lines |
| `blue`, `cyan`, `magenta` | links, headings and marks |

Each colour is `[red, green, blue]`, 0 to 255. A named theme needs a terminal that shows full colour.

## Adding a theme

1. Copy one of the files here and change its `name`, `about` and colours. Check it on the background it is meant
   for: every colour must stay readable beside plain text.
2. Import it in `packages/tui/src/style/theme.ts`, where the others are listed, and add its name to `THEME_NAMES` in
   `packages/cli/src/config/settings.ts`.
3. Run `bun run check`.
