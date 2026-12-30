# The tools for working on Keyser itself: Bun at the version CI uses, plus what the tests start.
FROM ubuntu:24.04
ARG BUN_VERSION=1.4.5
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl unzip git ripgrep bubblewrap python3 less procps \
 && rm -rf /var/lib/apt/lists/* \
 && git config --system --add safe.directory "*" \
 && case "$(dpkg --print-architecture)" in arm64) arch=aarch64 ;; *) arch=x64 ;; esac \
 && curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-${arch}.zip" \
 && unzip -q -j /tmp/bun.zip -d /usr/local/bin \
 && rm /tmp/bun.zip \
 && bun --version
# Ubuntu's own everyday user, so files you create in the editor are not root's.
USER ubuntu
