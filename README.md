# pimodel

`pimodel` imports models from an OpenAI-compatible provider into PI's `models.json`.

It is a lightweight Node.js CLI with a small interactive prompt dependency and no release build step.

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
| Models | Choose models interactively from the fetched provider catalog |

When models are discovered, the CLI renders them in this format:

```text
Available models (14):
  1. custom (unknown) [out=64000]
  2. auto (unknown) [out=64000]
  3. ring-2.6-1t (unknown) [ctx=262144, out=32800]
  4. mimo-v2.5-pro (unknown) [ctx=1000000, out=131000]
  5. gpt-5.3-codex (unknown) [ctx=400000, out=128000]
```

Interactive model selection behavior:

- `Up` / `Down`: move
- `Space`: select or unselect the current model
- `Enter`: confirm selection
- `Ctrl+C`: cancel

For large catalogs, the interactive picker uses a scrollable list instead of printing every model at once.
The flow first lets you choose between importing all models or interactively selecting a subset.
If you enter the multi-select picker and confirm with nothing checked, it imports all models.

## Output

By default it writes:

```text
~/.pi/agent/models.json
```

If `PI_CODING_AGENT_DIR` is set, it writes `${PI_CODING_AGENT_DIR}/models.json`.
