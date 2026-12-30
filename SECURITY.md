# Security

`keyser` runs commands and edits files on your machine at a model's direction. The [sandbox](docs/reference/sandbox.md) and the
permission question limit what it can do, and [the session guide](docs/guides/session.md) describes how to tighten or
loosen them. Windows has no command sandbox yet.

Saved keys and sign-ins are kept in `~/.keyser`, readable only by your account. They are sent only to the provider
they belong to.

## Reporting a problem

Please report a vulnerability privately through this repository's "Report a vulnerability" button under the
Security tab, not in a public issue. Include the version (`keyser --version`), your system, and the steps.
