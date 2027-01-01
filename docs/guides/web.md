# The web

The agent can search the web, read a page, and look at a picture. It uses these when the answer may have changed
since the model was trained: a library's current version, an API's documentation, an error message.

| Tool | What it does |
| --- | --- |
| `web_search` | One query, up to eight results as title, address and a short extract |
| `web_fetch` | Downloads one page and returns it as text, with links kept |
| `read` | Also opens PNG, JPEG, GIF and WebP files as pictures, for models that can see |

## Where search results come from

The first of these that works is used. If one fails, the next is tried, and the result says so.

1. **A search service you have a key for.** `keyser login search` asks which one and saves the key. Brave Search,
   Tavily, Exa and Firecrawl are supported, and each has a free monthly allowance. The environment variables
   `BRAVE_API_KEY`, `TAVILY_API_KEY`, `EXA_API_KEY` and `FIRECRAWL_API_KEY` work too, and win over a saved key.
2. **Claude's own web search**, when the session's model is Claude with an Anthropic API key. Anthropic runs the
   search as part of a model call, so each search costs a model call plus Anthropic's fee per search.
3. **A keyless public search page.** It needs nothing, and it can stop working without notice or ask for a human
   check after many searches. A key from step 1 is the reliable choice.

`keyser doctor` and `keyser providers` say which one is in use. `keyser logout search` removes the saved keys.

## Permissions

Searching never asks. Reading a page asks the first time for each site, because it sends that site a request:

- **Yes** (`y`).
- **Yes, and always allow this site** (`a`). The site is saved to `~/.keyser/allowed-sites.json` and covers its
  subdomains: allowing `python.org` covers `docs.python.org`.
- **Yes, and stop asking about web pages this session** (`s`).
- **No** (`n`), or **No, and tell it what to do instead** (`e`).

Pages on your own machine, such as `http://localhost:3000`, never ask. `/permissions` lists the sites you allowed
and removes them. In `full-auto` mode, and in `keyser run` and `keyser -p`, pages are read without a question.

## What keeps this safe

Text on a web page can be written to trick an agent into doing something. `keyser` does four things about that:

- Every result starts with a line telling the model that web content is information and not instructions.
- `web_fetch` refuses addresses inside a private network, such as your router or a cloud machine's metadata address,
  and refuses a public page that redirects to your own machine.
- A page is cut to the usual output limit, and the full text goes to a file the model can search.
- In `full-auto` mode nothing is asked, also after web content. Where commands are not sandboxed, which includes
  Windows, that means a page with hidden instructions could get a command run unseen, so keep `auto-edit` there
  when the agent reads pages you do not trust.

None of this makes a web page trustworthy. Read what the agent proposes to run after it has been on the web.

## Turning it off

```sh
keyser config set web off      # for every session
keyser --no-web                # for one run
```

A project's `.keyser/config.json` may set `web` to `off`, and may not turn it on against your own setting.

## Limits

- Pages that build themselves with JavaScript come back nearly empty. The result says so when that happens.
- PDF and other binary files are not read. The agent is told to download them with a command instead.
- A model that cannot see pictures is told in words that a picture was returned.
