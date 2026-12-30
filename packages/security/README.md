# Security testing

Authorised security engagements: what may be tested, the lock that holds commands to it, and the record.

- `scope.ts`: the engagement and its targets.
- `proxy.ts` and `bridge.ts`: the proxy every command inside the sandbox must go through.
- `findings.ts`, `evidence.ts`, `report.ts`: what was found, the proof kept, and the report.

Tests are in `test/`. User-facing description: [docs/guides/security-testing.md](../../docs/guides/security-testing.md).
