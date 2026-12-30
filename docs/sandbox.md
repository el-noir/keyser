# Sandbox

The sandbox is on by default (`--sandbox auto`). It has two layers:

- **File tools.** `write` and `edit` only touch the working directory and the temp directory. Paths are resolved
  through symlinks first. This holds on every system.
- **Commands.** `bash` runs under [bubblewrap](https://github.com/containers/bubblewrap) on Linux or `sandbox-exec`
  on macOS: the whole filesystem is readable, only the working directory, temp and the trace directory are
  writable, and there is no network.

Windows has no command sandbox yet. The file-tool rule still holds there, but a command can write anywhere your
account can and can use the network, so `--sandbox on` refuses to run.

| Flag | Effect |
| --- | --- |
| `--sandbox auto` | Use the command sandbox where it works. Where it does not, say so on stderr and keep the file-tool rule |
| `--sandbox on` | Refuse to run when no command sandbox works |
| `--sandbox off` | No limits. Right for a throwaway container, which is already the sandbox |
| `--allow-net` | Let commands use the network |
| `--allow-write <dir>` | Also allow writes here. Repeatable |

In a [security engagement](security-testing.md) the command sandbox also carries the scope lock: commands still have
no network of their own, and reach the engagement's targets, and nothing else, through a proxy inside `keyser`.

Bubblewrap needs unprivileged user namespaces, which most Docker containers and some CI runners block. `keyser`
checks by running a real sandboxed command at startup, not by looking for the binary. The model is told the
sandbox's rules in its system prompt, and the trace's first event records which backend was used.
