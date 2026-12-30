# Keyser in a container: the agent can change the project folder you hand it and nothing else on your machine.
# Build from the repository root:  docker build -f docker/Dockerfile -t keyser .
# Use it:                          see docker/README.md

FROM oven/bun:1.4.5-slim AS build
WORKDIR /src
# docker/Dockerfile.dockerignore keeps this to the source: no .git, no node_modules, no docs.
COPY . .
RUN bun install --frozen-lockfile
RUN bun build --compile --minify packages/cli/src/main.ts --outfile /out/keyser

FROM ubuntu:24.04
# What the agent reaches for in a project: git, a fast search, and certificates for the model's API.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git ripgrep \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/keyser /usr/local/bin/keyser
# Not root. The home folder is open so that `--user "$(id -u):$(id -g)"` works with any user id, and git is told
# that the mounted project is yours even when its owner has another id.
RUN (userdel --remove ubuntu 2>/dev/null || true) \
 && useradd --create-home --uid 1000 keyser \
 && mkdir -p /home/keyser/.keyser /work \
 && chmod 1777 /home/keyser /home/keyser/.keyser /work \
 && git config --system --add safe.directory "*"
ENV HOME=/home/keyser \
    KEYSER_HOME=/home/keyser/.keyser
USER keyser
WORKDIR /work
VOLUME /home/keyser/.keyser
ENTRYPOINT ["keyser"]
