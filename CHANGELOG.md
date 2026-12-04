# Changelog

## v0.5.0 — 2026-12-04

- **Breaking: imports are now declarative.** The selected models become the provider's model list: unselected entries are **removed** and their ids are listed. `--replace` is gone because every surviving model is reconciled instead of skipped.
- **Breaking: settings are overwritten in place, always.** `--allow-settings-change`, `SettingsConflictError`, `detectProviderConflict`, and the interactive rebind prompt are gone. A preset rebinds its own provider id; a custom endpoint updates whichever provider already uses its base URL.
- **New: identity rule.** A name bound to a different base URL is never taken over — the import lands on a suffixed id (`openai-2`) and says so, so two vendors cannot share one entry without a prompt.
- **New: field ownership on update.** `contextWindow`/`maxTokens` are overwritten only by a value measured from the endpoint or pi's catalog; an estimate never overwrites, so a hand-corrected limit survives. `samplingParams`, `headers`, and per-model `api`/`baseUrl` are never touched.
- **Flags reduced from 13 to 9.** Presets are a positional argument (`pimodel bailian`), `--models none` replaces `--credential-only`, and `--all` is redundant with `--models all`. Deprecated aliases (`--preset`, `--all`, `--replace`, `--allow-settings-change`, `--credential-only`) still parse and print a `deprecated:` line; they will be removed in 0.6.0.
- `--models none` keeps the stored base URL of an existing provider, so a credential-only write cannot break a proxy setup.
- Added `resolveProviderTarget` and `mergeModelEntry` exports; `mergeProviderConfig` now also returns `removedModels`.

## v0.4.3 — 2026-12-04

- **`--preset bailian` now targets the MaaS token-plan gateway** (`https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`), which serves Bailian in cn-beijing. The previous DashScope endpoint moved to **`--preset bailian-dashscope`**, so both remain reachable.
- The two Bailian gateways reject keys with different bodies (`InvalidApiKey` vs `invalid_api_key`), so each preset's auth hint now names the other gateway to try.
- Documented that the `/v1` segment is required: `…/compatible-mode/models` returns 404 while `…/compatible-mode/v1/models` answers. A base URL typed without `/v1` still ends up stored correctly, because discovery probes `/v1/models` first.
- Guarded by tests: every non-builtin preset URL ends in `/v1`, and no-v1 input is normalised after discovery.

## v0.4.2 — 2026-12-04

- A rejected API key now reports what the provider actually said instead of a generic "check the API key". Failed responses are parsed and the remote message is appended, so a `401` from Bailian reads `Incorrect API key provided. For details, see: …`.
- Added the `bailian-intl` preset for the Singapore region (`dashscope-intl.aliyuncs.com`). Bailian keys are region-bound, and the wrong region fails with a bare `401 invalid_api_key`.
- `--preset bailian` / `--preset bailian-intl` now print the matching region hint when authentication is rejected.
- `getModelListEndpoints` no longer probes `/v1/v1/models` when the base URL already ends in `/v1`, which removes a guaranteed 404 from every Bailian and OpenAI run.

## v0.4.1 — 2026-12-04

- Fixed the preset helpers being unreachable for programmatic use: `PROVIDER_PRESETS`, `resolvePreset`, `listPresets` and `presetNames` are now re-exported from the package entry point. `exports` in `package.json` only exposes `.`, so `@seqyuan/pimodel/src/presets.js` could not be imported. The CLI was unaffected.

## v0.4.0 — 2026-12-04

- **New:** provider presets. `pimodel --preset deepseek --api-key …` and `pimodel --preset bailian --api-key …` fill in the base URL, API and provider name, so the key is the only thing to type. The interactive flow now starts with a provider picker.
- **New:** credential-only mode (`--credential-only`, or automatic for a preset pi already ships). It writes just the API key and no `models` array, because pi replaces a catalog model with a `models` entry of the same id — writing the thinner entries this tool generates used to strip `cost`, `thinkingLevelMap`, `inputLimits` and `compat` from pi's own catalog.
- **New:** model metadata is filled from pi's catalog (`models-store.json`) when the endpoint cannot express it: `contextWindow`, `maxTokens`, plus `reasoning`, `input`, `thinkingLevelMap`, `compat`, `promptCache`, `inputLimits` and `cost`. Endpoint answers still win; the catalog only fills gaps. The summary reports how many models it covered.
- Bailian gets `compat.thinkingFormat: "qwen"` (top-level `enable_thinking`). A model-level `compat` identical to the provider-level one is dropped instead of duplicated.
- pi's catalog is read-only and degrades silently when missing or unparseable, so an older or newer pi cannot break the import.
- `cost` is copied only when all four required sub-fields are present.
- Added `getDefaultCatalogPath`, `readPiCatalog`, `findCatalogModel`, `applyCatalogMetadata` and `src/presets.js` exports.

## v0.3.0 — 2026-12-04

- **Behavior change:** a provider name is no longer silently rebound to a different base URL. `mergeProviderConfig` throws `SettingsConflictError` (`code: "SETTINGS_CONFLICT"`) when the supplied base URL differs from the stored one, leaving `models.json` untouched.
- Added `--allow-settings-change` to opt into the rebind, and an interactive confirmation (default **No**) for the same situation in a terminal. Non-interactive runs exit with code `2` and an actionable message.
- `--dry-run` previews a rebind as a warning instead of throwing.
- A rebind reports how many models from the old endpoint were kept, so orphaned model IDs are never silently carried over.
- Added `detectProviderConflict`, `maskSecret`, and `SettingsConflictError` exports so callers can pre-flight the check.
- Same endpoint with a rotated key still updates silently; a base URL alias (`…/v1/models` vs `…/v1`) is not mistaken for a move.
- **New:** imported models now carry `input: ["text", "image"]` when image support is verifiable, from the endpoint's modality or vision fields or, failing that, from an unambiguous model id (`-vl`, `vision`, `omni`, `claude`, `gemini`, `gpt-4o`/`gpt-5`, …). Vision models imported before this change were unusable for image attachments because pi defaulted them to `["text"]`.
- **New:** `reasoning` now also comes from endpoint capability flags, and an explicit `false` overrides the model-id heuristic instead of being ignored.
- Added `extractModelCapabilities` and `inferModelInput` exports, and a `capabilities: N image | M reasoning` line in the summary.
- Verified against `models.schema.json` from pi 1.7.0 and 1.8.0: 16 model fields, only `id` required; generated configs validate with zero errors.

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
