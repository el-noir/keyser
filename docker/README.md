# Keyser in a container

Running Keyser in a container gives it one folder of yours and nothing else: it can change the project you hand it,
and not the rest of your machine. Use it when you want the agent to work without asking, or on a machine with no
command sandbox.

## Build

From the repository root:

```sh
docker build -f docker/Dockerfile -t keyser .
```

The image holds the one-file `keyser` program, `git` and `ripgrep` on Ubuntu 24.04, and runs as a user that is not
root. There is no published image yet; you build it from the source you can read.

## Use

In the project you want to work on:

```sh
docker run --rm -it \
  --user "$(id -u):$(id -g)" \
  -v "$PWD:/work" \
  -v keyser-home:/home/keyser/.keyser \
  -e ANTHROPIC_API_KEY \
  keyser
```

| Part | Why |
| --- | --- |
| `--user "$(id -u):$(id -g)"` | Files the agent writes belong to you, and it can edit yours. Leave it out on Docker Desktop for Mac or Windows |
| `-v "$PWD:/work"` | The one folder the agent can see and change |
| `-v keyser-home:/home/keyser/.keyser` | Keeps your settings, sign-ins, sessions and receipts between runs |
| `-e ANTHROPIC_API_KEY` | Passes a key from your shell. Any provider's variable works, or run `keyser login` once inside |

Everything after the image name goes to `keyser`:

```sh
docker run --rm -it ... keyser setup
docker run --rm -it ... keyser fix "the total ignores the quantity"
docker run --rm     ... keyser -p "explain this folder"
docker run --rm     ... keyser receipt
```

A short name saves typing:

```sh
alias keyser-box='docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD:/work" -v keyser-home:/home/keyser/.keyser -e ANTHROPIC_API_KEY keyser'
```

## What to know

- **The container is the sandbox.** Keyser's own command sandbox needs rights a container does not give, so inside
  one it reports "no command sandbox" and `keyser doctor` says this is expected. Commands can do anything inside
  the container, which is your project folder and a throwaway system.
- **The network is open** unless you close it. `--network none` cuts it off entirely, which also cuts off the
  model, so that only suits a model served on your own machine through a socket or a private network you attach.
- **A model on your own machine** (Ollama, LM Studio) is at `host.docker.internal`, not `localhost`. On Linux add
  `--add-host host.docker.internal:host-gateway`, then point a provider at it in `providers.json`.
- **Your project's tools are not in the image.** If the agent needs `node`, `python` or `cargo` to run your tests,
  build your own image on top:

  ```dockerfile
  FROM keyser
  USER root
  RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pytest && rm -rf /var/lib/apt/lists/*
  USER keyser
  ```

- **No browser tool** inside the container, because no browser is installed.
