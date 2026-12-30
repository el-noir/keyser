# Browser

A browser the agent drives: the Chrome or Edge already installed, over the DevTools protocol.

- `cdp.ts`: finding and starting the browser, and the protocol connection.
- `tool.ts`: the `browser` tool and its session.

Tests are in `test/`. User-facing description: [docs/guides/browser.md](../../docs/guides/browser.md).
