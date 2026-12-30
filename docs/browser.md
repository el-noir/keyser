# The browser

The agent can drive a real browser, so it can open the app it is building, see what a page actually shows,
click through it and read the console, instead of guessing from the code.

It uses the Chrome, Edge, Chromium or Brave already installed on your computer. Nothing is downloaded. `keyser
doctor` says which one it found; if it finds none, the agent simply has no browser tool. To point it at a
specific one, set `KEYSER_BROWSER` to the program's full path.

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
