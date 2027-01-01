# Tests that use Keyser like a person

Each package keeps its own tests in `packages/<name>/test`. The tests here are different: they start the real
`keyser` command in a fresh project, with a fresh home folder, and check what a person would see.

| Folder | What it checks |
| --- | --- |
| `e2e/` | Whole journeys: first-time setup, fixing a bug test-first, the receipt and replay, continuing a session, skills, settings, a bad connection |
| `schemas/` | That the files in [`schemas/`](../schemas) accept exactly what the program accepts |
| `support/` | The stand-in model, the launcher and the schema checker the tests share |

## Run them

```sh
bun test tests            # only these
bun run check             # everything, as CI does
```

They need no API key and no network. They run on Linux, macOS and Windows.

## How a test plays the model

`support/standin.ts` is a small server that speaks the OpenAI chat API, and Anthropic's for the provider
`claudelab`. What the "model" does is written in the
task itself, so a test reads top to bottom like the session it describes:

```ts
const d = desk();                                  // a home folder, a project folder, a stand-in provider
await d.keyser(["setup"], "\n2\n");                // answer the setup questions
d.file("price.js", "...");
const run = await d.keyser(["fix", task("total() ignores the quantity", [
  { name: "bash", input: { command: "bun check.js" } },                       // the model's first move
  { name: "edit", input: { path: "price.js", old: "...", new: "..." } },      // its second
  { name: "bash", input: { command: "bun check.js" } },
  "total() now multiplies by the quantity.",                                  // its final reply
])]);
expect(d.model.toolResults()[0]).toContain("total is wrong");                 // what keyser handed back
```

It can also go wrong on purpose. Set `d.model.control.fault` to make chosen requests fail: an error status, a dropped
connection, an empty answer, or an answer that is cut, falls silent or carries a broken line after a few words.
`KEYSER_BACKOFF_MS` is how long one second of waiting takes, so a test does not wait for real.

```ts
d.model.control.fault = (request, nth) => (nth === 2 ? { after: 3, then: "cut" } : undefined);
```

To test what only happens in a terminal, `session()` in `support/terminal.ts` opens a session in a real one: type
into it, wait for words on the screen, resize it, send a signal or close the window. Those tests are skipped on
Windows.

A stand-in cannot tell you whether a real model would make good choices. It can tell you that when a model
makes these moves, Keyser runs them, shows the right things and records the truth.

## Add one

Write the journey the way you would do it by hand, then assert on what you would look at: the files, what was
printed, and what the model was sent (`d.model.requests`). Never point a test at your real `~/.keyser`; `desk()`
gives every test its own.
