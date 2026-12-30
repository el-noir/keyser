# Security testing

For testing systems you have permission to test: your own, a client's under a signed agreement, a bug bounty
programme's listed targets, or a practice lab. Testing a system without its owner's permission is illegal in most
places, and nothing here changes what a model is willing to do.

An engagement gives a session three things that a plain session does not have: a lock that holds it to the targets,
findings that are confirmed by `keyser` and not by the model, and a log of what was sent.

## Set the scope

```sh
keyser scope set --name "Acme web test" \
  --target app.acme.test --target "*.staging.acme.test" --target 10.0.5.0/24 \
  --authorized-by "Jane Doe, CTO of Acme, agreement signed 12 May" \
  --until 2027-02-01 --rule "no testing of /payments" --rate 10
```

The scope belongs to the folder you run this in. `--authorized-by` is required: `keyser` cannot check permission, so
it records who you say gave it, and that line goes on the report. A target is a host name, an address, a
`*.` wildcard under a domain, an address block, or a URL, with a port when only that port is in scope.

| Command | What it does |
| --- | --- |
| `keyser scope` | Show the engagement |
| `keyser scope add <target>` | Add targets |
| `keyser scope off`, `keyser scope on` | Stop and start holding sessions to it |
| `keyser scope clear` | Remove it. Findings and evidence are kept |
| `--no-scope` | Ignore it for one run |

## The lock

While an engagement is on, commands run with no network of their own. Their only way out is a proxy inside `keyser`
that passes a connection when its host and port are a target and the date is inside the window, and refuses it
otherwise. The browser is started behind the same proxy. A refused request gets an answer that says why, so the
model learns the boundary instead of retrying.

- A tool that honours `HTTP_PROXY` and `HTTPS_PROXY`, which most do, works as usual against targets.
- A tool that ignores them cannot connect to anything. Raw sockets and other protocols are closed, so a port scan
  of a target has to go through a tool that can use an HTTP proxy.
- Requests are spaced to stay under the rate limit, 20 a second unless you set `--rate`.
- HTTPS is passed through unopened. The log records the host and port, not the content.

The lock for commands needs the [command sandbox](../reference/sandbox.md): Linux with bubblewrap, or macOS. **On Windows, or with
`--sandbox off`, commands are only pointed at the proxy and a program can go around it.** The session says so when
it starts, `/scope` shows it, and the report states it. The browser is held to the targets on every system. The
macOS rule is written and has not yet been tried on a Mac.

Web search and page reading stay available for looking things up. They are recorded in the log as actions and are
not routed through the lock; start the session with `--no-web` to turn them off.

## Findings that are confirmed

The agent records a vulnerability with the `finding` tool. It must give a proof command, the text that shows the
effect, and a control command: the same request without the payload. `keyser` then runs the proof twice and the
control once itself. The finding is **confirmed** only when:

- the expected text appears in both proof runs,
- it does not appear in the control,
- the proof actually sent something to a target, and
- the target named is in scope.

Anything else is kept as an **unconfirmed lead**, with the reason, and the agent is told not to present it as a
vulnerability. An expected text that would match anything is refused.

`keyser findings` lists them, and `/findings` does the same in a session.

This check removes findings the model only believed in. It does not judge severity, and a confirmed finding still
deserves a person's eye before it goes to a client.

## The evidence log and the report

Every request let through, every request refused, every action of the agent and every finding is appended to
`~/.keyser/engagements/<folder>/evidence.jsonl`. Each line carries the hash of the line before it.

```sh
keyser evidence      # counts, and whether the chain is intact; exit code 1 when a line was changed or removed
keyser report                      # security-report.md
keyser report -f html              # one page
keyser report -f pdf               # printed by the installed Chrome or Edge
keyser report -f sarif             # for code-scanning tools; confirmed findings only
```

The report has the scope and who gave permission, each confirmed finding with its proof, control and what was
seen, the unconfirmed leads apart from them, the counts from the log, and a plain statement of how AI was used.

The chain shows whether the file was edited after the fact. It is kept on your own machine, so it cannot show that
to someone who does not trust the machine.
