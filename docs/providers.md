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
ah login groq        # reads the key from stdin and saves it in ~/.agent-harness/auth.json, readable only by you
ah providers         # lists providers and whether each has a key
ah logout groq
```

The environment variable wins over a saved key.

## Your own providers

Add any server that speaks one of the wire formats (`anthropic`, `openai`, `responses`, `google`) in `~/.agent-harness/providers.json`:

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
`~/.agent-harness/chatgpt.json`, readable only by you. Usage counts against your plan's own limits, which you can
cap per app in ChatGPT Settings > Usage.

Sign-in with a Claude.ai subscription is not offered. Anthropic's terms do not allow third-party apps to route
requests through Pro or Max credentials, so Claude models need an API key or a cloud provider.
