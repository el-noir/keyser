# Releasing

1. Set the new version in `packages/cli/package.json` and `apps/desktop/package.json`. They must be the same.
2. Add a `## <version>` section at the top of `CHANGELOG.md`. Its text becomes the release notes.
3. Merge that to `main`.
4. Either push a tag, `git tag v<version> && git push origin v<version>`, or open the **release** workflow under
   the repository's Actions tab and press **Run workflow** on `main`. The button creates the tag for you.

The workflow (`.github/workflows/release.yml`) then:

- runs `bun run check`;
- builds one archive per system with `bun scripts/build-release.ts`: Linux x64 and arm64 (glibc and musl), macOS
  arm64 and x64, Windows x64, plus `SHA256SUMS`;
- installs each archive with `install.sh` or `install.ps1` on a runner of that system and starts the program,
  including Alpine for the musl build and Windows PowerShell 5.1;
- builds the desktop app's installers through `.github/workflows/desktop.yml`, installs each on its own system and
  drives the installed app;
- publishes the GitHub release with the archives, the installers and their checksums.

`install.sh` and `install.ps1` always fetch the latest release, so a published release is live for new installs at
once. To try a build without publishing, open a pull request that touches a release file: it runs everything
except the last step.

## Building locally

```sh
bun scripts/build-release.ts              # every system, into dist/
bun scripts/build-release.ts linux-x64    # just one
```

Each program carries the Bun runtime, so it is around 100 MB unpacked and needs nothing installed.
