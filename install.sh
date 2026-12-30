#!/bin/sh
# Installs keyser: downloads the one-file program for this system from the latest release, checks it against the
# release's SHA256SUMS, and puts it in ~/.local/bin. Nothing else is installed and nothing needs root.
#   curl -fsSL https://raw.githubusercontent.com/el-noir/keyser/main/install.sh | sh
# Settings: KEYSER_VERSION (a release tag, default the latest), KEYSER_INSTALL_DIR (default ~/.local/bin).
set -eu
REPO="el-noir/keyser"
dir="${KEYSER_INSTALL_DIR:-$HOME/.local/bin}"
if [ -n "${KEYSER_RELEASE_URL:-}" ]; then base="$KEYSER_RELEASE_URL"
elif [ -n "${KEYSER_VERSION:-}" ]; then base="https://github.com/$REPO/releases/download/$KEYSER_VERSION"
else base="https://github.com/$REPO/releases/latest/download"; fi

fail() { echo "install: $1" >&2; exit 1; }
command -v curl >/dev/null 2>&1 || fail "curl is needed"
command -v tar >/dev/null 2>&1 || fail "tar is needed"

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "unsupported system $(uname -s). On Windows, use install.ps1 from the same place." ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) fail "unsupported CPU $(uname -m)" ;;
esac
# A Mac on Apple silicon can run this script under Rosetta and report x86_64.
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then arch=arm64; fi
target="$os-$arch"
# Alpine and other musl systems need the musl build.
if [ "$os" = linux ] && { [ -e /etc/alpine-release ] || (ldd --version 2>&1 | grep -qi musl); }; then target="$target-musl"; fi
archive="keyser-$target.tar.gz"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
echo "install: downloading $archive"
curl -fsSL --retry 3 -o "$tmp/$archive" "$base/$archive" || fail "could not download $base/$archive"
curl -fsSL --retry 3 -o "$tmp/SHA256SUMS" "$base/SHA256SUMS" || fail "could not download the checksums"

want="$(awk -v f="$archive" '$2 == f { print $1 }' "$tmp/SHA256SUMS")"
[ -n "$want" ] || fail "the release has no checksum for $archive"
if command -v sha256sum >/dev/null 2>&1; then got="$(sha256sum "$tmp/$archive" | awk '{ print $1 }')"
elif command -v shasum >/dev/null 2>&1; then got="$(shasum -a 256 "$tmp/$archive" | awk '{ print $1 }')"
else fail "sha256sum or shasum is needed to check the download"; fi
[ "$want" = "$got" ] || fail "the download does not match its checksum. Nothing was installed."

tar -xzf "$tmp/$archive" -C "$tmp"
mkdir -p "$dir"
# Move into place in one step, so a running keyser is never half replaced.
mv "$tmp/keyser" "$dir/.keyser.new"
chmod 755 "$dir/.keyser.new"
mv -f "$dir/.keyser.new" "$dir/keyser"
echo "install: $("$dir/keyser" --version) is at $dir/keyser"

case ":$PATH:" in
  *":$dir:"*) echo "Run: keyser" ;;
  *)
    echo "$dir is not on your PATH. Add this line to your shell's startup file, then open a new terminal:"
    echo "  export PATH=\"$dir:\$PATH\""
    echo "Or run it now with: $dir/keyser"
    ;;
esac
