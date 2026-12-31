# Plain words

Keyser can talk to someone who does not write code. Turn it on once:

```
keyser config set words plain
```

or for one session with `keyser --words plain`, or inside a session with `/words plain`. `/words technical` goes
back. The Words row in `/settings` does the same.

Three things change. The work itself does not: the same tools, the same tests, the same proof.

## The agent writes for you

The model is told that its reader has never programmed. It uses everyday words, explains a technical word the
first time it needs one, leaves code out unless you ask for it, and ends each task with three short parts: what it
did, how it knows it works, and what you may want to check.

This part is the model's own writing, so how well it is done depends on the model.

## Each command is explained before you say yes

When Keyser stops to ask about a command, the question gains a part headed "In plain words":

```
The agent wants to run this command:

  $ rm -rf build && npm test

In plain words
  This does these things, in order:
    1. Deletes folders and everything inside them.
    2. Runs the project's tests, which are small programs that check the code does what it should.
  Careful: Deleted files do not go to the recycle bin. /undo can bring back files inside this project
  folder, but nothing outside it.
```

**This explanation does not come from the model.** Keyser looks it up from the command itself, in a list it
carries of about 170 common commands. So a model cannot describe a risky command as a harmless one.

- A command that only reads is marked "It only looks. It changes nothing." That line appears only when every part
  of the command is known and none of them writes anything.
- What can hurt is said outright: deleting, a forced push, administrator rights, sending data to a site, running
  something straight from the internet, and anything `/undo` cannot take back.
- A program Keyser does not know is called that: "Keyser has no plain description for it." It is never guessed at.
  A command written inside another command is flagged and not described.
- Edits to files and tools from outside Keyser get a line too.

The explanation says what a command is for. It cannot know what a project's own programs do when they run:
"runs the project's tests" is true of `npm test` whatever those tests then do.

You are asked about commands according to your permission setting, as before. Plain words change what the
question says, not when it is asked.

## The receipt in plain words

After a task that changed files, the receipt reads like this:

```
Receipt
  Result         CHECKED: something that could have failed was run after the last change, and it passed.
  What changed   1 new file
                 hello.js (new)
  How we know    1 other command was run after the last change: it passed.
                 Keyser ran these itself and read the results. None of this is the AI model's own word.
  What it means  Nothing the check covers is broken. It does not show that the problem you asked about is
                 gone, because no test of that problem was seen failing first.
  Used           $0.02, 4 steps, 12 seconds
```

It is the same receipt as the technical one, built from the same record of what was run. `keyser receipt --words
plain` prints the last one this way, and `keyser receipt --words technical` the other way, whatever the setting.
The Markdown receipt for a pull request (`keyser receipt --md`) stays technical, since its readers are reviewers.

## In a project

A project's `.keyser/config.json` may set `words` to `plain`, so everyone who opens it gets plain words. It
cannot set `technical` against your own setting.
