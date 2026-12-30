# Questions, task lists and background commands

Three tools help the agent with longer work. None of them asks for permission by itself, and all three can be
turned off per model by leaving their names out of a profile's `tools` list.

| Tool | What it does |
| --- | --- |
| `ask` | Puts one question to you, with two to four answers to pick from |
| `todo` | Keeps a short list of steps and shows it as it changes |
| `job` | Follows or stops a command that `bash` started in the background |

## Questions

When a request can be read in ways that lead to different work, the agent can stop and ask. The question
appears above the box you type in. Move with the arrow keys and press Enter, or choose **Something else** and
type your own answer. Esc closes the question, and the agent then goes with its own judgement and says which
way it went.

The agent can only ask in the full interface. In `keyser run`, with `--plain` or `--quiet`, and when the output is
piped, nobody is there to answer, so the model is not given the tool at all.

## Task lists

For work with three or more steps the agent writes a list and updates it as it goes. Each update is shown as a
card:

```
✓ Read the current routes
▸ Add the export route
○ Test it
```

The list is the agent's own note. It does not limit what the agent does, and nothing is run from it.

## Background commands

A command that never ends, such as a dev server or a file watcher, would hold the agent until its time limit.
The agent can start one in the background instead, by calling `bash` with `background` set. The call returns
at once with an id such as `job1`, and the `job` tool then:

- reads what the job printed since the last look, and can wait up to two minutes for more,
- stops the job and everything it started,
- lists every job with its state.

What you should know:

- A background command is still a command. It asks for permission the same way, and runs in the same sandbox.
- At most eight jobs run at once.
- Each job's full output is kept in the session's trace folder, under `jobs/`.
- Jobs belong to the session. They are stopped when you quit, when a run ends, and when you start a new
  conversation with `/new`.
- The check that runs before the agent may say "done" does not count a background start as a test run.
