# The browser

The agent can drive a real browser, so it can open the app it is building, see what a page actually shows,
click through it and read the console, instead of guessing from the code.

It uses the Chrome, Edge, Chromium or Brave already installed on your computer. Nothing is downloaded. `keyser
doctor` says which one it found; if it finds none, the agent simply has no browser tool. To point it at a
specific one, set `KEYSER_BROWSER` to the program's full path.

In the desktop app the agent needs none of them: it works in the app's own Browser panel. See
[In the desktop app](#in-the-desktop-app) below.

## What the agent can do

One tool, `browser`, with these actions:

| Action | What it does |
| --- | --- |
| `open` | Opens an address and returns the page as text |
| `read` | Returns the page as it is now |
| `click` | Clicks a link, button or other element |
| `type` | Types into a field, or picks a choice in a list; can press Enter afterwards |
| `screenshot` | Takes a picture of the page, for models that can see pictures |
| `console` | Returns console messages and errors since the last look |
| `script` | Runs JavaScript in the page and returns the result |
| `close` | Closes the browser |

The page comes back as text with every link, button and field numbered:

```
# Todos
[1 link "About us"]
[2 field "New todo"] [3 select "Priority" = "Low"] [4 button "Add"]
- Buy milk (High)
```

The agent then says `click 4` or `type 2`. It can also name an element by the words on it or by a CSS selector.

## What to know

- The browser runs **without a window** and with a **new, empty profile** each time. None of your logins,
  history, cookies or open tabs are in it, and nothing is kept when it closes.
- Pages on your own machine, such as `http://localhost:3000`, open without a question. Any other site asks
  once, the same way reading a web page does, and "always allow" sites are shared with page reading. See
  [The web](web.md).
- With the web turned off (`--no-web` or `keyser config set web off`) the browser still opens pages on your own
  machine, and nothing else.
- What a page shows is marked as outside content, like any web page.
- The browser is not inside the command sandbox. It can reach the network even when commands cannot.
- It starts the first time the agent uses it and is stopped when the session ends or a new conversation starts.
- One page at a time. Links that open a new tab, file downloads and file uploads are not handled yet.

## In the desktop app

In the desktop app the agent's browser is a page in the **Browser** panel, beside the conversation. The first time
the agent uses its browser the page opens there, marked with a pointer in its tab.

- **You watch.** Every page it opens, every click and everything it types happens in front of you. A ring shows
  for a moment where it is about to click.
- **You can use the page too.** Scroll, click and type in it like any web page.
- **Take over** makes the agent wait. Its next action on the page holds until you press **Hand back**, so the two of
  you never click at once. Use it to sign in somewhere, get past a question the site asks, or show the agent where
  to look. When you hand back, the agent is told you used the page and reads it again before it goes on.
- **A screenshot is a picture in the conversation.** Click it to see it larger.
- **Its own sign-ins.** The agent's pages keep cookies and sign-ins of their own between sessions, apart from the
  pages you open yourself with the Browser button. The agent never sees what you are signed in to in your own
  pages, or in the browser you use every day. What you sign in to in the agent's page stays there for it.
- Each chat has its own page. Closing the page does no harm: the agent opens it again the next time it needs it.
- The agent goes on working when the window is behind others.

Everything else is the same as in the terminal: other sites than your own machine ask first unless you allowed
them, and what a page says is treated as information, never as instructions. During a security engagement, and
when Keyser is started outside the app, the browser is the one without a window described above.
