# Code checks and helpers

## Type errors right after an edit

When the agent changes a file, `keyser` asks the project's language server what is wrong with that file now, and
adds any errors to the result of the edit:

```
Edited src/cart.ts: 1 replacement, first at line 12.

The language server reports 1 error in this file now:
line 14: error: Property 'totl' does not exist on type 'Cart'.
```

The agent sees its mistake at once, instead of several steps later when a build fails. Only errors are added,
not warnings, and a clean file adds nothing.

## The `lsp` tool

The same language server answers questions about the code the way the compiler understands it:

| Action | What it returns |
| --- | --- |
| `definition` | Where a name is declared |
| `references` | Every place a name is used |
| `hover` | A name's type and documentation |
| `symbols` | A file's outline, or names across the project |
| `diagnostics` | Errors and warnings in a file |

The agent names a symbol by its text, such as `CompletionGate`, not by a column number.

## Which language servers

`keyser` uses the language servers already on your computer. It downloads none. It looks in the project's
`node_modules/.bin` first, then on your `PATH`.

| Language | Looked for |
| --- | --- |
| TypeScript, JavaScript | `tsc` from TypeScript 7 or later (its server is built in), `tsgo`, or `typescript-language-server` |
| Python | `basedpyright-langserver`, `pyright-langserver`, `pylsp` |
| Go | `gopls` |
| Rust | `rust-analyzer` |
| C, C++ | `clangd` |

The tool is offered only when a server is installed for a language the project uses. `keyser doctor` says what it
found. A server starts the first time a file of its language is edited or asked about, and stops with the
session.

## Safety

A language server loads code from the project, the same as your editor does.

- Where the command sandbox works (Linux with bubblewrap, macOS), the server runs inside it: no network, and
  writes only inside the project.
- Where there is no sandbox (Windows), `keyser` asks once per project before starting one. "Yes, for this project
  from now on" is remembered in `~/.keyser/trusted-lsp.json`.
- In `keyser run`, where nobody can be asked, a server without a sandbox starts only if you set
  `keyser config set lsp on` or already said yes for the project.
- `keyser config set lsp off` turns it all off. A project file can turn it off, never on.

## Helper agents

For a wide search, the agent can hand a question to a helper with the `task` tool. A helper is the same model
with its own, empty conversation. It reads and searches as much as it needs and sends back only what it found,
so the main conversation does not fill up with files it no longer needs.

- A helper can only look: `read`, `search`, `lsp`, the web tools and skills. It cannot edit files, run commands,
  ask you questions or start helpers of its own.
- Several helpers can run at the same time when the agent asks for them in one step.
- A helper stops after 40 steps at most. If it stops early, the agent is told its answer is unfinished.
- What a helper spends is added to the session's totals and counts toward `--max-cost`.
- Each helper's own trace is kept under `helpers/` in the session's trace folder.
