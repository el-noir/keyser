#!/usr/bin/env bash
# Sets up everything bin/ah needs. Safe to run again. Needs only bash and curl on Linux or macOS.
set -euo pipefail
core="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUN_VERSION="1.4.5"

have() { command -v "$1" >/dev/null 2>&1; }

if [ -x "$core/.bun/bin/bun" ]; then
  bun="$core/.bun/bin/bun"
elif have bun; then
  bun="bun"
else
  case "$(uname -s)" in Linux) os=linux ;; Darwin) os=darwin ;; *) echo "install.sh: unsupported system $(uname -s)" >&2; exit 1 ;; esac
  case "$(uname -m)" in x86_64 | amd64) arch=x64 ;; aarch64 | arm64) arch=aarch64 ;; *) echo "install.sh: unsupported CPU $(uname -m)" >&2; exit 1 ;; esac
  target="bun-$os-$arch"
  # Alpine and other musl systems need the musl build.
  if [ "$os" = linux ] && { [ -e /etc/alpine-release ] || (ldd --version 2>&1 | grep -qi musl); }; then target="$target-musl"; fi
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  echo "install.sh: downloading Bun $BUN_VERSION ($target)"
  curl -fsSL --retry 3 -o "$tmp/bun.zip" "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION/$target.zip"
  # Bun ships only as a zip, and bare task images often have no unzip. Try what is there before installing anything.
  if have unzip; then
    unzip -q "$tmp/bun.zip" -d "$tmp"
  elif have python3; then
    python3 -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$tmp/bun.zip" "$tmp"
  elif have bsdtar; then
    bsdtar -xf "$tmp/bun.zip" -C "$tmp"
  elif have busybox && busybox unzip -q "$tmp/bun.zip" -d "$tmp" 2>/dev/null; then
    :
  else
    sudo=""
    if [ "$(id -u)" != 0 ]; then
      have sudo || { echo "install.sh: need unzip or python3 to unpack Bun, and cannot install one without root" >&2; exit 1; }
      sudo="sudo"
    fi
    if have apt-get; then
      $sudo apt-get update -qq && DEBIAN_FRONTEND=noninteractive $sudo apt-get install -y -qq unzip >/dev/null
    elif have apk; then
      $sudo apk add --no-cache unzip >/dev/null
    elif have dnf; then
      $sudo dnf install -y -q unzip
    elif have yum; then
      $sudo yum install -y -q unzip
    else
      echo "install.sh: need unzip or python3 to unpack Bun" >&2
      exit 1
    fi
    unzip -q "$tmp/bun.zip" -d "$tmp"
  fi
  mkdir -p "$core/.bun/bin"
  mv "$tmp/$target/bun" "$core/.bun/bin/bun"
  chmod +x "$core/.bun/bin/bun"
  bun="$core/.bun/bin/bun"
fi

cd "$core"
"$bun" install --production --frozen-lockfile
chmod +x "$core/bin/ah"
"$core/bin/ah" --help >/dev/null
echo "install.sh: ready, $core/bin/ah"
