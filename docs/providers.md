# Providers

`--model` is `<provider>/<model>`. The providers are data, in [`providers.json`](../packages/core/providers.json):

| Provider | Wire format | Key |
| --- | --- | --- |
| `anthropic` | Anthropic Messages (official SDK) | `ANTHROPIC_API_KEY` |
| `openai` | OpenAI-compatible chat completions | `OPENAI_API_KEY` |
| `openai-responses` | OpenAI Responses | `OPENAI_API_KEY` |
| `chatgpt` | OpenAI Responses | ChatGPT sign-in, see below |
| `gemini` | Google Gemini | `GEMINI_API_KEY` |
| `openrouter`, `deepseek`, `groq`, `xai`, `mistral`, `together`, `fireworks`, `cerebras` | OpenAI-compatible | `<NAME>_API_KEY` |
| `ollama`, `lmstudio` | OpenAI-compatible, local | none |

Any model a provider serves can be named. A model without its own profile runs on the generic one.

## Keys

Set the provider's environment variable, or save the key once:

```sh
ah login groq        # reads the key from stdin and saves it in ~/.ah/auth.json, readable only by you
ah providers         # lists providers and whether each has a key
ah logout groq
```

The environment variable wins over a saved key.

## Your own providers

Add any server that speaks one of the wire formats (`anthropic`, `openai`, `responses`, `google`) in `~/.ah/providers.json`:

```json
{ "mylab": { "wire": "openai", "baseUrl": "http://gpu-box:8000/v1", "keyEnv": "MYLAB_KEY" } }
```

Then `--model mylab/qwen-coder`. For a one-off, `--model openai/<name> --base-url http://localhost:8000/v1` also works.

## Sign in with ChatGPT

```sh
ah login chatgpt                      # opens the browser; approve plan usage when asked
ah run --model chatgpt/<model> ...    # model calls are paid from your ChatGPT Plus or Pro plan
ah logout chatgpt
```

This follows OpenAI's published flow for open-source, locally run apps
([docs](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)): a loopback redirect with PKCE, a
client id issued to this install on first sign-in, and rotating refresh tokens kept in
`~/.ah/chatgpt.json`, readable only by you. Usage counts against your plan's own limits, which you can
cap per app in ChatGPT Settings > Usage.

## Sign in with Claude

```sh
ah login claude                       # opens the browser; approve, then paste the code it shows
ah run --model claude/<model> ...     # or claude/sonnet, opus, haiku; paid from your Claude plan
ah logout claude
```

`ah login claude` runs `ah`'s own OAuth sign-in against Anthropic, with PKCE and no client secret, the same flow
Claude Code uses: it opens `claude.ai`, you approve, and paste back the authorization code shown. The access and
refresh tokens are kept in `~/.ah/claude.json`, readable only by you, and refreshed before they expire.
`ah login claude --debug` prints each step with every code and token hidden.

If you have not signed `ah` in but Claude Code is installed and signed in, `ah` reads its stored credentials
(`~/.claude/.credentials.json`) instead, so either sign-in serves `--model claude/<model>`.

> Using a Claude.ai Pro or Max plan from a third-party program is a grey area in Anthropic's terms, and Anthropic can
> restrict accounts without notice. An API key, with the `anthropic` provider, is the route its rules plainly allow.

## Claude through your installed Claude Code (experimental)

If Claude Code is installed and you are signed in to it, `ah` can hand the work to it instead of using its own engine:

```sh
ah login claude-code                 # installs Claude Code if you agree, then starts its own sign-in
ah --model claude-code/sonnet        # or opus, haiku, or default for Claude Code's own choice
ah setup                             # the same, as a choice in the provider list
ah logout claude-code                # signs Claude Code out, with its own command
```

`ah login claude-code` does three things, in order. If the `claude` program is missing it shows Anthropic's install
command and asks before running it. Then it starts Claude Code's own sign-in (`claude auth login`) in your terminal:
Claude Code opens the browser and keeps the login. Then it asks Claude Code whether it is signed in, and says so.

`ah` looks for the program on your `PATH` and in `~/.local/bin`, where Anthropic's installer puts it (`claude.exe` or
`claude.cmd` on Windows). Set `AH_CLAUDE_BIN` to its full path if it lives somewhere else.

What this is, plainly:

- `ah` starts the `claude` program installed on your computer, as Anthropic published it, and shows its work in the
  session. You sign in inside Claude Code. `ah` never sees, stores or sends that login; this route uses no sign-in of
  `ah`'s own (unlike `ah login claude` above).
- Claude Code does the work with its own tools and its own permission rules. `ah`'s sandbox, permission questions,
  `/undo` and proof check do not apply. `ah`'s three modes are passed on as Claude Code's `default`, `acceptEdits` and
  `bypassPermissions`, and commands you always allow in `ah` are passed on as allow rules.
- A message typed while it works is sent with your next message, since Claude Code cannot take one mid-task this way.
- Usage counts against your own Claude plan or key, whichever Claude Code is signed in with.

Anthropic's [rules](https://code.claude.com/docs/en/legal-and-compliance) say an end user may sign in to the unmodified
Claude Code with their own plan, and that a product running Claude Code must agree to Anthropic's Commercial Terms.
Its Agent SDK page also says other products may not offer Claude.ai plan limits unless approved. How those apply to a
program like this one is not fully clear, and Anthropic can restrict accounts without notice. An API key, with the
`anthropic` provider, is the route its rules plainly allow.

