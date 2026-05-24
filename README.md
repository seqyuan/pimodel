# pimpo

`pimpo` imports models from an OpenAI-compatible provider into PI's `models.json`.

It is a Node.js CLI tool for importing OpenAI-compatible models into PI.

## Install

```bash
npm install -g pimpo
```

Then run the interactive importer:

```bash
pimpo
```

Non-interactive usage:

```bash
pimpo \
  --base-url https://api.example.com \
  --api-key sk-... \
  --provider example \
  --models all
```

By default it writes:

```text
~/.pi/agent/models.json
```

If `PI_CODING_AGENT_DIR` is set, it writes `${PI_CODING_AGENT_DIR}/models.json`.

## PI Package

`pimpo` also ships a PI extension. After publishing to npm, it can be installed into PI:

```bash
pi install npm:pimpo
```

Inside PI, run:

```text
/pimpo
```

The extension writes the same `models.json` file and also registers the imported provider for the current session.

## Commands

```bash
pimpo --help
pimpo --list --base-url http://localhost:11434 --provider ollama
pimpo --dry-run --base-url https://api.example.com --api-key sk-... --provider example --models all
pimpo --replace-existing --base-url https://api.example.com --api-key sk-... --provider example --models all
```

Useful options:

- `--base-url <url>`: provider base URL
- `--api-key <key>`: API key; can be empty for local providers
- `--provider <name>`: PI provider name
- `--models <all|ids|indexes>`: model selection, for example `all`, `1,3`, or `gpt-4.1,deepseek-chat`
- `--config <path>`: custom `models.json` path
- `--dry-run`: print what would be written without changing files
- `--replace-existing`: overwrite existing model fields when model IDs already exist
- `--no-enrich`: skip per-model detail requests

## Release

The npm artifact is generated under `.release/npm`, following the same pattern as `pianno`:

```bash
corepack pnpm release:preflight:smoke
corepack pnpm release:pack
cd .release/npm
npm publish
```
