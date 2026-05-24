# pimodel

`pimodel` imports models from an OpenAI-compatible provider into PI's `models.json`.

It is a lightweight Node.js CLI with no package runtime dependencies and no release build step.

## Install

```bash
npm install -g @seqyuan/pimodel
```

## Usage

```bash
pimodel
```

The tool will interactively prompt for:

| Prompt | Description |
|---|---|
| Base URL | Provider base URL (e.g. `https://api.openai.com`) |
| API Key | API key; leave empty for local providers |
| Provider name | PI provider name to create or update |
| Models | Which models to import (`all`, numbers, or model IDs) |

## Output

By default it writes:

```text
~/.pi/agent/models.json
```

If `PI_CODING_AGENT_DIR` is set, it writes `${PI_CODING_AGENT_DIR}/models.json`.
