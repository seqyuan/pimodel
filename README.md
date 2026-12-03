# pimodel

`pimodel` imports models from an OpenAI-compatible provider into PI's `models.json`.

It is a lightweight Node.js CLI with a small interactive prompt dependency and no release build step.

## Install

```bash
npm install -g @seqyuan/pimodel
```

## Usage

```bash
pimodel            # fully interactive import
pimodel --help     # show help
pimodel --version  # print version
```

The tool will interactively prompt for:

| Prompt | Description |
|---|---|
| Base URL | Provider base URL (e.g. `https://api.openai.com/v1`) |
| API Key | API key, hidden while typing; leave empty for local providers |
| Provider name | PI provider name to create or update |
| Models | Choose models interactively from the fetched provider catalog |

### Scripted / non-interactive imports

Every prompt has a flag, so the CLI can run without a TTY:

```bash
pimodel --base-url https://api.openai.com/v1 \
        --provider openai \
        --api-key "$OPENAI_API_KEY" \
        --all --dry-run
```

| Flag | Description |
|---|---|
| `--base-url <url>` | Provider base URL |
| `--api-key <key>` | API key; omit or pass `""` for providers without auth |
| `--provider <name>` | PI provider name to create or update |
| `--api <api>` | PI API for the provider (default `openai-completions`) |
| `--models <list>` | `all`, numbers (`1,3`), ranges (`1-5`), or model IDs |
| `--all` | Import every discovered model |
| `--config <path>` | Alternate `models.json` path |
| `--dry-run` | Print the plan and write nothing |
| `--replace` | Overwrite metadata of models that already exist |
| `--no-enrich` | Skip per-model detail endpoints |

Answers may also be piped, in prompt order:

```bash
printf 'https://api.openai.com/v1\n%s\nopenai\nall\n' "$OPENAI_API_KEY" | pimodel
```

### Endpoint discovery

The CLI automatically tries multiple endpoint paths to fetch the model list:

- `/v1/models` — OpenAI / most compatible providers
- `/models`
- `/api/models`
- `/api/tags` — Ollama

If a base URL is given without `/v1`, the stored `baseUrl` gains the `/v1` prefix when discovery succeeded on `/v1/models` or `/api/tags`, because PI appends `/chat/completions` to the stored value.

### Model display format

When models are discovered, the CLI renders them in this format:

```text
Available models (14):
  1. custom - unknown | out=64000
  2. auto - unknown | out=64000
  3. ring-2.6-1t - unknown | ctx=262144 | out=32800
  4. mimo-v2.5-pro - unknown | ctx=1000000 | out=131000
  5. gpt-5.3-codex - unknown | ctx=400000 | out=128000
```

### Interactive model selection

The flow first lets you choose between importing all models or interactively selecting a subset.

- `Up` / `Down`: move
- `Space`: select or unselect the current model
- `Enter`: confirm selection
- `Ctrl+C`: cancel

For large catalogs, the interactive picker uses a scrollable list instead of printing every model at once.
The picker requires at least one selected model; cancelling is `Ctrl+C`.

### Non-interactive mode

When stdin or stdout is not a TTY (e.g. piped input), the tool falls back to a prompt-based mode: it prints the model table and asks you to type `all`, model numbers (`1,3`), ranges (`1-5`), or model IDs.

### Provider matching and re-import

Providers are matched in this order:

1. the provider name (case-insensitive),
2. an existing provider with the same `baseUrl` + `apiKey`,
3. a single existing provider with the same `baseUrl` — a warning is printed because its stored connection settings are replaced.

Re-importing an existing provider **overwrites** `baseUrl` and `apiKey` with the latest values, so you can fix wrong URLs or rotate credentials. Passing `--api-key ""` removes a stored key.

New models are added; existing models are skipped unless `--replace` is given.

### Output safety

`models.json` contains plaintext API keys, so `pimodel`:

- writes the file atomically (temp file + rename) — an interrupted run cannot truncate your config,
- writes it with `0600` permissions,
- keeps the previous version as `models.json.bak`,
- adds `"$schema": "https://pi.dev/schemas/models.schema.json"` when the file does not have one.

### Metadata enrichment

If the provider's model list does not include context window or max output tokens, the CLI automatically tries model detail endpoints (`/v1/models/{id}`, `/models/{id}`, `/api/models/{id}`, Ollama `/api/show`) to fill in the gaps, a few models at a time.

For models where detail endpoints also don't return limits, `pimodel` falls back to **conservative** values derived from the model ID (unknown models get 8k context / 4k output). Under-estimating only makes PI compact earlier; over-estimating produces rejected requests. Every estimated field is listed in the summary so you can correct it in `models.json`. Models whose ID suggests reasoning support (`thinking`, `o3`, `deepseek-r1`, …) are flagged with `reasoning: true`.

## Output

By default it writes:

```text
~/.pi/agent/models.json
```

If `PI_CODING_AGENT_DIR` is set, it writes `${PI_CODING_AGENT_DIR}/models.json`.

## Programmatic use

```js
import { fetchModels, importModels } from "@seqyuan/pimodel";

const models = await fetchModels("https://api.openai.com/v1", process.env.OPENAI_API_KEY);
const result = await importModels({
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  apiKey: process.env.OPENAI_API_KEY,
  fetchedModels: models,
  modelIds: ["gpt-4o-mini"],   // or allModels: true / modelIndexes: [1, 2]
  dryRun: false,
  replaceExisting: false
});

console.log(result.configPath, result.addedModels.length, result.warnings);
```

Other exports: `parseModelList`, `selectModels`, `mergeProviderConfig`, `readModelsConfig`, `writeModelsConfig`, `convertToPiModels`, `estimateModelParams`, `deriveProviderBaseUrl`, `getModelListEndpoints`, `fetchModelsResult`, `fetchModelDetail`, `enrichModelsWithRemoteMetadata`, `getDefaultModelsConfigPath`.
