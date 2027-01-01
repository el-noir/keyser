# Phone

The page a phone loads to use Keyser on a computer, and the lock on the link between the two. The user's side of it
is in [docs/guides/phone.md](../../docs/guides/phone.md).

- `page/`: the page itself. Preact, bundled into the `keyser` program through an HTML import, so nothing is read from
  disk at run time. It has its own `tsconfig.json` because it runs in a browser.
  - `phone.ts`: the phone's side of the link and everything the page knows.
  - `app.tsx`: every screen. `talk.ts` groups a conversation, `words.tsx` draws the agent's Markdown as elements.
  - `fonts/`: Inter and Commit Mono, as in the desktop app, under their own licences.
- `src/seal.ts`: the sealed channel both sides use. The hub's side is `packages/cli/src/serve/phone.ts`.

The messages are in `packages/protocol/src/phone.ts`.

The page is served over plain http on a local address, where a browser offers no Web Crypto. That is why the sealing
is done by a library in the page, and why nothing in `page/` may rely on an API that needs a secure context
(notifications, service workers, the clipboard).
