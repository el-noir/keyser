# Profiles

How keyser treats each model and where it sends requests, as data. The engine imports these files, so they travel
inside the compiled program, and no code checks a model by name.

- `models/*.json`: one file per model family. It says which wire format the family speaks, its context window and
  output limit, which tools it gets, its prices, and the effort levels each model accepts. A model name is matched
  against the `match` patterns; the most literal pattern wins.
- `providers.json`: the built-in providers. Each entry gives the wire format, the address, and the environment
  variable that holds the key.

## Adding a model or a provider

- A new model in a family that is already here usually needs nothing, or one more pattern in `match` or
  `effortLevels`.
- A new family is a new file in `models/`, imported in `packages/core/src/model/profile.ts` beside the others.
- A provider that speaks one of the existing wire formats is one line in `providers.json`. For your own machine
  only, put it in `~/.keyser/providers.json` instead; see [Providers](../docs/guides/providers.md).

Run `bun run check` afterwards: the tests load every profile.
