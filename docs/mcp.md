# More tools: MCP servers and skills

## MCP servers

The [Model Context Protocol](https://modelcontextprotocol.io) lets a separate program offer tools to an agent:
your issue tracker, a database, a design tool. `keyser` connects to such servers and lets the agent use their tools.

### Add one

```sh
# A local program
keyser mcp add files -- npx -y @modelcontextprotocol/server-filesystem .

# A remote server, with a token taken from your environment
keyser mcp add tracker https://mcp.example.com/mcp --header "Authorization:Bearer ${TRACKER_TOKEN}"

keyser mcp list          # starts each server and shows its tools
keyser mcp remove files
```

Your servers are kept in `~/.keyser/mcp.json`, in the same shape other agents use, so an entry copied from their
docs works:

```json
{
  "mcpServers": {
    "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."] },
    "tracker": { "url": "https://mcp.example.com/mcp", "headers": { "Authorization": "Bearer ${TRACKER_TOKEN}" } }
  }
}
```

`${NAME}` in a command, its arguments, its `env` or a header is replaced with that environment variable, so a
token never has to be written into the file.

### How the agent uses them

A server can bring dozens of tools, and listing them all would make every model call slower and dearer. So the
agent is given two small tools instead:

| Tool | What it does |
| --- | --- |
| `tool_search` | Finds tools by what they do and returns each match's name and arguments |
| `tool_call` | Runs one of them |

Servers start the first time the agent searches, not when the session opens. `/mcp` in a session shows each
server and how many tools it brought, or why it could not start.

### What to know before adding one

- A local server is a program on your computer with your rights. It is **not** inside the command sandbox.
  Add only servers you trust.
- Every call to an outside tool asks for your OK unless you chose "never ask". "Stop asking this session"
  covers that one tool only.
- What a tool returns is treated like a web page: it is marked as outside content, and where there is no
  sandbox, commands ask again after it even with asking off.
- `keyser run` asks nothing, so there an outside tool runs as soon as the model calls it.
- Remote servers are reached with the headers you give. Browser sign-in (OAuth) for remote servers is not
  built yet.

### Servers that come with a project

A project can list servers for everyone who works on it in `.keyser/mcp.json` (`keyser mcp add --project ...`).
Because that file starts programs, `keyser` does not use it from a project you cloned until you have read it and
run:

```sh
keyser mcp trust
```

You are asked again whenever the file changes. If a project and your own list use the same name, yours wins.

## Skills

A skill is a folder of instructions for one kind of work, such as how your team writes release notes. The
agent sees each skill's name and one-line description, and loads the full text only when a task matches.

```
~/.keyser/skills/release-notes/SKILL.md
```

```md
---
name: release-notes
description: How we write release notes for this product
---
Start with breaking changes. Use the headings in template.md.
```

Other files in the folder, such as `template.md` above, are listed to the agent when it loads the skill, and it
reads them when the instructions mention them.

Skills are read from these folders, later ones winning when two share a name:

1. `~/.claude/skills` (so skills you already wrote for Claude Code work)
2. `~/.keyser/skills`
3. `.claude/skills` in the project
4. `.keyser/skills` in the project

`keyser skills` lists what was found, and `/skills` does the same inside a session.
