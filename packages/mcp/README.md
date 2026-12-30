# MCP

Model Context Protocol servers: more tools for the agent, from servers the user lists.

- `client.ts`: one server connection, over stdio or HTTP.
- `hub.ts`: every configured server, and the two tools that search and call theirs.

Tests are in `test/`. User-facing description: [docs/guides/mcp.md](../../docs/guides/mcp.md).
