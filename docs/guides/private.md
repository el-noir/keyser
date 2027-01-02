# Private mode

For code that must not leave your machine. Start a session with

```
keyser --private --model ollama/<model>
```

or turn it on for good with `keyser config set private on`. A project can also ask for it in its own
`.keyser/config.json`, so that everyone who opens that project gets it; a project cannot turn yours off.

## What it does

| | In private mode |
| --- | --- |
| The model | Must run on this machine: its address has to be `localhost`, `127.x.x.x` or `::1`. Ollama and LM Studio are set up out of the box (`ollama/<model>`, `lmstudio/<model>`). Any other model is refused before a single request is made |
| The web | Off. The agent has no web search and no page reading |
| The browser | Off. A browser makes requests of its own in the background that Keyser could not hold |
| MCP servers | Not started. They are other programs, or other machines |
| Commands | Run in the sandbox with no network (Linux and macOS). See below for Windows |
| Language servers | Only inside the sandbox |
| Keyser's own requests | Every one is checked before it leaves. One for anywhere but this machine is refused and counted |

Reading and editing files, running the tests, the proof receipt, undo and memory all work as usual: none of them
needs the network.

## The check that nothing was sent

Everything Keyser itself sends, to the model or anywhere else, goes through one door, and in private mode that
door refuses any address that is not this machine. A run ends with what went through it:

```
Private: 14 requests made, all to this machine (localhost:11434 (14)). Nothing was sent anywhere else.
```

In a session, `/private` shows the same at any time, with what is switched off, and `/status` includes it. If
something did try to reach out, the line says how many requests were refused and where they were for. They were
not sent.

A conversation held in private mode stays in it. `keyser -c` and `keyser -r` carry on with it in private mode also
without the flag, so one forgotten word does not send all of it to a provider.

## Where commands cannot be held: Windows

On Linux (bubblewrap) and macOS (sandbox-exec) a command the agent runs has no network at all. On Windows, and
on a Linux machine without bubblewrap, Keyser has no way to keep a command off the network yet.

There, private mode does not pretend. In the full session **every command waits for your yes**, whatever your
permission setting says, with no "always allow": you are the check, so read the command before you agree. Where
nobody is watching (`keyser -p`, `keyser run`, overnight, worker agents) private mode refuses to start and says
why.

## What it does not cover

- **A model address on your own network.** A model on another computer in the building is not "this machine", and
  is refused. There is no list of trusted addresses yet.
- **What a command does inside the sandbox** is its own business: it can read your project. It cannot send it.
- **Programs you start yourself**, your editor, your shell and the model server are outside Keyser. If your model
  server sends data somewhere, Keyser cannot see that.
- `--allow-net` and a security engagement both put commands on the network, so neither can be combined with
  private mode. Keyser says so and stops.
