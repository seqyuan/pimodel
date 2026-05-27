# Changelog

## 0.2.3

- Fixed provider re-imports to overwrite stored `baseUrl` and `apiKey` so connection settings can be corrected after an initial bad import.

## 0.2.2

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
