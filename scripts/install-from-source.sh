#!/usr/bin/env bash
# Sets up keyser from this source tree: fetches Bun if it is missing and installs dependencies. Safe to run again.
# Needs only bash, curl and tar on Linux or macOS. This is the install step in benchmarks/CONTRACT.md.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
keyser="$root/packages/cli/bin/keyser"
BUN_VERSION="1.4.5"

have() { command -v "$1" >/dev/null 2>&1; }

if [ -x "$root/.bun/bin/bun" ]; then
  bun="$root/.bun/bin/bun"
elif have bun; then
  bun="bun"
else
  case "$(uname -s)" in Linux) os=linux ;; Darwin) os=darwin ;; *) echo "install: unsupported system $(uname -s)" >&2; exit 1 ;; esac
  case "$(uname -m)" in x86_64 | amd64) arch=x64 ;; aarch64 | arm64) arch=aarch64 ;; *) echo "install: unsupported CPU $(uname -m)" >&2; exit 1 ;; esac
  target="bun-$os-$arch"
  # Alpine and other musl systems need the musl build.
  if [ "$os" = linux ] && { [ -e /etc/alpine-release ] || (ldd --version 2>&1 | grep -qi musl); }; then target="$target-musl"; fi
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  echo "install: downloading Bun $BUN_VERSION ($target)"
  # The npm registry serves Bun as a tarball, which needs only tar. GitHub's release is a zip, kept as the fallback.
  if have tar && curl -fsSL --retry 3 -o "$tmp/bun.tgz" "https://registry.npmjs.org/@oven/$target/-/$target-$BUN_VERSION.tgz" && tar -xzf "$tmp/bun.tgz" -C "$tmp"; then
    mkdir -p "$tmp/$target"
    mv "$tmp/package/bin/bun" "$tmp/$target/bun"
  else
    curl -fsSL --retry 3 -o "$tmp/bun.zip" "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION/$target.zip"
    if have unzip; then
      unzip -q "$tmp/bun.zip" -d "$tmp"
    elif have python3; then
      python3 -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$tmp/bun.zip" "$tmp"
    elif have bsdtar; then
      bsdtar -xf "$tmp/bun.zip" -C "$tmp"
    else
      echo "install: could not unpack Bun. Install tar, unzip or python3 and run this again." >&2
      exit 1
    fi
  fi
  mkdir -p "$root/.bun/bin"
  mv "$tmp/$target/bun" "$root/.bun/bin/bun"
  chmod +x "$root/.bun/bin/bun"
  bun="$root/.bun/bin/bun"
fi

cd "$root"
"$bun" install --production --frozen-lockfile
chmod +x "$keyser"
"$keyser" --help >/dev/null
echo "install: ready, $keyser"
