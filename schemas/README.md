# Schemas for Keyser's files

These tell an editor what may go in each of Keyser's JSON files, so it can complete names, show what each one
means, and underline a mistake before you run anything.

| Schema | For |
| --- | --- |
| [config.schema.json](config.schema.json) | `~/.keyser/config.json`, `.keyser/config.json`, `.keyser/config.local.json` |
| [mcp.schema.json](mcp.schema.json) | `~/.keyser/mcp.json`, `.keyser/mcp.json` |
| [providers.schema.json](providers.schema.json) | `~/.keyser/providers.json` |

## Use one

Add a `$schema` line at the top of the file. Keyser ignores the line, and `keyser config set` keeps it.

```json
{
  "$schema": "https://raw.githubusercontent.com/el-noir/keyser/main/schemas/config.schema.json",
  "model": "anthropic/claude-opus-5-6",
  "approvals": "auto-edit"
}
```

Or leave your files alone and tell VS Code once, in its `settings.json`:

```json
{
  "json.schemas": [
    { "fileMatch": ["**/.keyser/config.json", "**/.keyser/config.local.json"], "url": "https://raw.githubusercontent.com/el-noir/keyser/main/schemas/config.schema.json" },
    { "fileMatch": ["**/.keyser/mcp.json"], "url": "https://raw.githubusercontent.com/el-noir/keyser/main/schemas/mcp.schema.json" },
    { "fileMatch": ["**/.keyser/providers.json"], "url": "https://raw.githubusercontent.com/el-noir/keyser/main/schemas/providers.schema.json" }
  ]
}
```

## They cannot drift

`tests/schemas/schemas.test.ts` feeds the same files to the schema and to the program and fails when the two
disagree, and when a setting exists in one and not the other. Add a setting to the program and that test tells you
to add it here.
