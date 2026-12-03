# Changelog

## v0.2.6 — 2026-12-04

- Added `node:test` coverage for the CLI layer: argument parsing, model selection, input validation, and the buffered stdin reader (`src/cli-helpers.js`).
- Extracted the pure CLI helpers out of `src/cli.js` into `src/cli-helpers.js` and made the line reader injectable so the piped-stdin fix is regression-tested.
- Removed the leftover `pimpo.mjs` shim and the stray `report-cover.jpg` asset from the package.

## v0.2.5 — 2026-12-03

- Fixed piped stdin: `printf 'url\nkey\nname\nall\n' | pimodel` no longer hangs after the first prompt (buffered lines are queued instead of dropped).
- Fixed the stored `baseUrl` missing its `/v1` prefix. PI appends `/chat/completions`, so a provider discovered via `/v1/models` or Ollama `/api/tags` is now stored with the prefix required to actually make requests.
- Writes `models.json` atomically, with `0600` permissions, and keeps `models.json.bak`.
- Added `"$schema": "https://pi.dev/schemas/models.schema.json"` to newly written configs.
- Unknown models now get conservative estimates (8k context / 4k output) instead of 200k; estimated fields are listed in the summary.
- Added CLI flags: `--base-url`, `--api-key`, `--provider`, `--api`, `--models`, `--all`, `--config`, `--dry-run`, `--replace`, `--no-enrich`.
- Numeric model selection supports ranges (`1-5`) and reports out-of-range numbers instead of silently dropping them.
- Selecting no models in the interactive picker is now a cancel instead of "import everything".
- Provider re-import matches by name first, then `baseUrl` + `apiKey`, then a unique `baseUrl` (so a corrected key no longer creates a duplicate provider). Passing an empty API key now clears the stored one.
- Prompt input is validated with retries, and the API key is hidden while typing.
- Model detail lookups run with bounded concurrency instead of strictly one model at a time.
- `readModelsConfig` keeps unrelated top-level keys and reports unparsable JSON with the file path.
- Added `node:test` coverage for parsing, merging, and file writes.

## v0.2.4 — 2026-05-28

- Documentation updates to match current behavior.

## v0.2.3 — 2026-05-27

- Fixed provider re-imports to overwrite stored `baseUrl` and `apiKey` so connection settings can be corrected after an initial bad import.

## v0.2.2 — 2026-05-27

- Replaced the hand-rolled model picker with `@clack/prompts`.
- Changed large model catalogs to use a scrollable interactive list instead of rendering every model at once.
- Added an upfront choice between importing all models and interactively selecting a subset.
- Fixed `--version` to read from `package.json`.

## 0.1.4

- Updated `--help` output to describe the interactive model picker keys.

## 0.1.3

- Documented the interactive model list display format in the README.
- Added keyboard-driven model selection with arrow keys, `Space`, and `Enter`.

## 0.1.2

- Renamed the npm package to `@seqyuan/pimodel`.
- Renamed the CLI command to `pimodel`.
- Prepared the repository rename from `pimpo` to `pimodel`.

## 0.1.1

- Simplified the package to a standalone interactive CLI published directly from the repo root.
- Removed the PI extension entry and release-build packaging flow.
- Removed publish-time preflight gates and pnpm-based install/build steps to keep the package lightweight.

## 0.1.0

- Initial Node.js CLI for importing OpenAI-compatible models into PI.
- Added PI package extension entry that registers `/pimpo`.
- Added release build, pack, smoke, and preflight scripts.
