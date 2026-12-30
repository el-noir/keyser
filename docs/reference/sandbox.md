# Sandbox

The sandbox is on by default (`--sandbox auto`). It has two layers:

- **File tools.** `write` and `edit` only touch the working directory and the temp directory. Paths are resolved
  through symlinks first. This holds on every system.
- **Commands.** `bash` runs under [bubblewrap](https://github.com/containers/bubblewrap) on Linux or `sandbox-exec`
  on macOS: the whole filesystem is readable, only the working directory, temp and the trace directory are
  writable, and there is no network.

On Windows, commands run with a write-restricted token at low integrity: they can read what you can read, and can
write, change or delete only in the working directory and a temp folder of their own. Anything else is refused by
Windows as "access denied". Nothing is installed and no administrator rights are needed: a small helper is built
once with the C# compiler that ships with Windows. The working directory gets one extra permission entry, for an
identity that belongs to no account, and is labelled low integrity, which means other low-integrity programs on
your machine, such as a browser's own sandboxed parts, could write in it too.

**It runs commands in PowerShell.** Git Bash cannot start inside it, which other tools with a Windows sandbox find
too. So with Git for Windows installed, the default (`--sandbox auto`) keeps your commands in Git Bash with no
command sandbox, as before, and `keyser config set sandbox on` (or `--sandbox on`) moves them to PowerShell inside
the sandbox. Without Git Bash, commands already run in PowerShell and the sandbox is used straight away.

**The network is not blocked on Windows.** Closing it for a command takes administrator rights, which `keyser` does
not ask for. Commands are pointed at a proxy address that does not answer, which a program can ignore. For that
reason a session on Windows still asks before each command in the default mode, as it did before, and a
[security engagement](../guides/security-testing.md) locks only the browser there. `keyser doctor` says whether the sandbox
could be set up. Setting `KEYSER_WINDOWS_SANDBOX=off` turns it off.

| Flag | Effect |
| --- | --- |
| `--sandbox auto` | Use the command sandbox where it works. Where it does not, say so on stderr and keep the file-tool rule |
| `--sandbox on` | Refuse to run when no command sandbox works |
| `--sandbox off` | No limits. Right for a throwaway container, which is already the sandbox |
| `--allow-net` | Let commands use the network |
| `--allow-write <dir>` | Also allow writes here. Repeatable |

In a [security engagement](../guides/security-testing.md) the command sandbox also carries the scope lock: commands still have
no network of their own, and reach the engagement's targets, and nothing else, through a proxy inside `keyser`.

Bubblewrap needs unprivileged user namespaces, which most Docker containers and some CI runners block. `keyser`
checks by running a real sandboxed command at startup, not by looking for the binary. The model is told the
sandbox's rules in its system prompt, and the trace's first event records which backend was used.
