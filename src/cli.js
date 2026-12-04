#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { stdin as input, stdout as output } from "node:process";
import { cancel, isCancel, multiselect, password, select, text } from "@clack/prompts";
import {
  CancelledError,
  EndOfInputError,
  UsageError,
  createLineFeed,
  formatModelDescription,
  parseArgs,
  parseModelSelection,
  parseModelsFlag,
  printModelTable,
  validateAnswer,
  validateBaseUrl,
  validateProviderName
} from "./cli-helpers.js";
import {
  DEFAULT_API,
  deriveProviderBaseUrl,
  fetchModelsResult,
  getDefaultCatalogPath,
  importModels,
  normalizeBaseUrl,
  readPiCatalog
} from "./core.js";
import { listPresets, presetNames, resolvePreset } from "./presets.js";

const { version: VERSION } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

let lineFeed;

main().catch((error) => {
  closePrompts();
  if (error instanceof CancelledError) {
    process.exitCode = 1;
    return;
  }
  if (error instanceof UsageError) {
    console.error(`Error: ${error.message}`);
    console.error("Run pimodel --help for usage.");
    process.exitCode = 2;
    return;
  }
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (options.help) {
    printHelp();
    return;
  }

  if (options.version) {
    console.log(VERSION);
    return;
  }

  await runImport(options);
}

async function runImport(options) {
  try {
    for (const note of options.deprecations ?? []) {
      console.error(`deprecated: ${note}`);
    }

    const preset = await resolvePresetChoice(options);
    const skipModels = parseModelsFlag(options.models)?.skipModels;

    const baseUrl = options.baseUrl
      ?? preset?.baseUrl
      ?? await askText({
        message: "Base URL",
        placeholder: "https://api.openai.com/v1",
        validate: validateBaseUrl
      });
    const apiKey = options.apiKey ?? await resolveApiKey(options);
    const provider = options.provider
      ?? preset?.id
      ?? await askText({
        message: "Provider name",
        placeholder: "openai",
        validate: validateProviderName
      });
    const api = options.api ?? preset?.api;

    // A provider pi already ships models for needs the key alone: writing a
    // `models` array would replace the catalog entries with thinner ones.
    if (skipModels ?? Boolean(preset?.builtIn)) {
      const result = await importModels({
        provider,
        baseUrl,
        apiKey,
        api,
        compat: preset?.compat,
        presetId: preset?.id,
        configPath: options.configPath,
        dryRun: options.dryRun,
        skipModels: true
      }, (message) => console.error(`- ${message}`));

      printSummary(result);
      return;
    }

    console.error("\nFetching models...");
    let discovery;
    try {
      discovery = await fetchModelsResult(baseUrl, apiKey, (message) => console.error(`- ${message}`));
    } catch (error) {
      // A region-bound provider rejects the wrong region's key with a bare 401,
      // so name the likely fix instead of leaving the user to guess.
      if (preset?.authHint && /Authentication rejected/.test(error.message)) {
        throw new Error(`${error.message}\n${preset.authHint}`);
      }
      throw error;
    }

    if (discovery.models.length === 0) {
      throw new Error("The provider returned an empty model list");
    }

    const selection = await chooseModels(discovery.models, options);

    const result = await importModels({
      baseUrl,
      apiKey,
      provider,
      api,
      compat: preset?.compat,
      presetId: preset?.id,
      catalog: await readPiCatalog(getDefaultCatalogPath(), (message) => console.error(`- ${message}`)),
      configPath: options.configPath,
      dryRun: options.dryRun,
      enrich: options.noEnrich ? false : undefined,
      fetchedModels: discovery.models,
      discoveredEndpoint: discovery.endpoint,
      ...selection
    }, (message) => console.error(`- ${message}`));

    printSummary(result);
  } finally {
    closePrompts();
  }
}

function printSummary(result) {
  const action = result.createdProvider ? "created" : "updated";
  const matched = result.matchedBy === "new" ? "" : ` (matched by ${result.matchedBy})`;
  console.error(`\n${action} provider: ${result.matchedProvider}${matched}`);
  console.error(`config: ${result.configPath}`);

  if (result.credentialOnly) {
    console.error("mode: credential-only (models come from pi's own catalog)");
  }

  if (normalizeBaseUrl(result.baseUrl) !== normalizeBaseUrl(result.requestedBaseUrl)) {
    console.error(`baseUrl: ${result.baseUrl} (adjusted from ${result.requestedBaseUrl}; PI appends /chat/completions)`);
  } else {
    console.error(`baseUrl: ${result.baseUrl}`);
  }

  if (!result.credentialOnly) {
    const removed = result.removedModels ?? [];
    console.error(
      `models: ${result.addedModels.length} added | ${result.updatedModels.length} updated | ` +
      `${removed.length} removed`
    );
    // Deletions are the one destructive part of a declarative import, so the
    // ids are named instead of counted.
    const preview = removed.slice(0, 10).map((model) => model.id);
    if (preview.length > 0) {
      const more = removed.length > preview.length ? `, ... ${removed.length - preview.length} more` : "";
      console.error(`removed: ${preview.join(", ")}${more}`);
    }
  }

  const imageModels = result.piModels.filter((model) => model.input?.includes("image"));
  const reasoningModels = result.piModels.filter((model) => model.reasoning);
  if (imageModels.length > 0 || reasoningModels.length > 0) {
    console.error(`capabilities: ${imageModels.length} image | ${reasoningModels.length} reasoning`);
  }

  if (result.catalogFields?.size > 0) {
    const keys = new Set();
    for (const fields of result.catalogFields.values()) {
      for (const field of fields) {
        keys.add(field);
      }
    }
    console.error(
      `metadata: ${result.catalogFields.size} model(s) filled from pi's catalog (${[...keys].join(", ")})`
    );
  }

  if (result.estimatedModels.length > 0) {
    const preview = result.estimatedModels.slice(0, 8)
      .map((item) => `  - ${item.id} (${item.missing.join(", ")})`);
    console.error(
      `estimated ${result.estimatedModels.length} model(s) from the model id; ` +
      "values are conservative, edit models.json if a model misbehaves:"
    );
    for (const line of preview) {
      console.error(line);
    }
    if (result.estimatedModels.length > preview.length) {
      console.error(`  ... ${result.estimatedModels.length - preview.length} more`);
    }
  }

  for (const warning of result.warnings) {
    console.error(`warning: ${warning}`);
  }

  if (result.dryRun) {
    console.error("dry run: nothing was written");
  } else if (result.backupPath) {
    console.error(`backup: ${result.backupPath}`);
  }
}

/**
 * Resolves the provider preset, either from the positional argument or from the
 * first interactive prompt. A custom endpoint keeps the old behaviour: `--base-url`
 * or a typed URL.
 */
async function resolvePresetChoice(options) {
  if (options.preset !== undefined) {
    const preset = resolvePreset(options.preset);
    if (!preset) {
      throw new UsageError(
        `Unknown provider "${options.preset}". Try one of: ${presetNames().join(", ")}`
      );
    }
    return preset;
  }

  if (options.baseUrl || !isInteractive()) {
    return undefined;
  }

  const choice = await select({
    message: "Provider",
    options: [
      ...listPresets().map((preset) => ({
        value: preset.id,
        label: preset.label,
        hint: preset.builtIn ? `${preset.baseUrl} · models from pi's catalog` : preset.baseUrl
      })),
      { value: "custom", label: "Custom OpenAI-compatible endpoint", hint: "type the base URL yourself" }
    ]
  });

  if (isCancel(choice)) {
    cancel("Cancelled");
    throw new CancelledError();
  }

  return choice === "custom" ? undefined : resolvePreset(choice);
}

async function resolveApiKey(options) {
  // Fully scripted runs (base URL + provider given, no TTY) must not block on a
  // prompt that can never be answered.
  if (!isInteractive() && options.baseUrl && options.provider) {
    return "";
  }
  return await askText({
    message: "API Key (leave empty for local providers)",
    secret: true,
    allowEmpty: true
  });
}

async function chooseModels(models, options) {
  const requested = parseModelsFlag(options.models);
  if (requested) {
    return requested;
  }

  if (!isInteractive()) {
    printModelTable(models);
    const answer = await askText({
      message: "Models to import (all, numbers, ranges, or model IDs; none keeps the stored list)",
      defaultValue: "all"
    });
    return parseModelSelection(answer);
  }

  return await pickModelsInteractive(models);
}

async function pickModelsInteractive(models) {
  const indexWidth = String(models.length).length;
  const mode = await select({
    message: `Import ${models.length} discovered models`,
    options: [
      { value: "all", label: "Import all models", hint: "fast path for large catalogs" },
      { value: "pick", label: "Choose models interactively", hint: "scrollable multi-select" }
    ]
  });

  if (isCancel(mode)) {
    cancel("Model selection cancelled");
    throw new CancelledError();
  }
  if (mode === "all") {
    return { allModels: true };
  }

  const selectedIds = await multiselect({
    message: `Select models to import (${models.length} available)`,
    options: models.map((model, index) => ({
      value: model.id,
      label: `${String(index + 1).padStart(indexWidth, " ")}. ${model.id}`,
      hint: formatModelDescription(model)
    })),
    maxItems: getModelPageSize(),
    // Selecting nothing is a cancel, not "import every model".
    required: true
  });

  if (isCancel(selectedIds)) {
    cancel("Model selection cancelled");
    throw new CancelledError();
  }

  return { modelIds: selectedIds };
}

function getModelPageSize() {
  const rows = output.rows ?? 24;
  return Math.max(7, Math.min(18, rows - 8));
}

function isInteractive() {
  return Boolean(input.isTTY && output.isTTY);
}

function getLineFeed() {
  if (lineFeed) {
    return lineFeed;
  }

  lineFeed = createLineFeed(input, {
    eofMessage: "stdin closed before every prompt was answered; pass --base-url, --provider, and --api-key to skip prompts",
    onPrompt: (promptText) => process.stderr.write(promptText)
  });

  return lineFeed;
}

function closePrompts() {
  lineFeed?.close();
  lineFeed = undefined;
}

async function askText({ message, placeholder, defaultValue, validate, secret = false, allowEmpty = false }) {
  if (isInteractive()) {
    const prompt = secret ? password : text;
    const answer = await prompt({
      message,
      ...(secret ? {} : { placeholder, defaultValue }),
      validate: (value) => validateAnswer(value, { message, validate, allowEmpty })
    });

    if (isCancel(answer)) {
      cancel("Cancelled");
      throw new CancelledError();
    }

    return String(answer ?? "").trim();
  }

  const feed = getLineFeed();
  for (;;) {
    const suffix = defaultValue ? ` (${defaultValue})` : "";
    let raw;
    try {
      raw = await feed.next(`${message}${suffix}: `);
    } catch (error) {
      if (allowEmpty && error instanceof EndOfInputError) {
        // Nothing left to read: an optional value simply stays empty.
        console.error("");
        return "";
      }
      throw error;
    }
    const answer = raw.trim() || defaultValue || "";
    const problem = validateAnswer(answer, { message, validate, allowEmpty });
    if (!problem) {
      return answer;
    }
    console.error(problem);
  }
}

function printHelp() {
  console.log(`pimodel ${VERSION}

Import OpenAI-compatible provider models into PI models.json.

Usage:
  pimodel [preset]        # ${presetNames().join(", ")}
  pimodel --base-url <url> --provider <name>

Positional:
  [preset]            Known provider; fills in its base URL, API and name

Options:
  --base-url <url>    Provider base URL (e.g. https://api.openai.com/v1)
  --api-key <key>     API key; omit or pass "" for providers without auth
  --provider <name>   PI provider name to create or update
  --api <api>         PI API for the provider (default ${DEFAULT_API})
  --models <list>     "all", numbers ("1,3"), ranges ("1-5"), model IDs, or
                      "none" to keep the stored list untouched
  --config <path>     Alternate models.json path
  --dry-run           Print the plan and write nothing
  --no-enrich         Skip per-model detail endpoints
  --help, -h          Show help
  --version, -v       Show version

Imports are declarative: the selected models become the provider's model list,
so unselected models are removed and their ids are listed. Settings are
overwritten in place. A name already bound to a different base URL is never
stolen: the import lands on a suffixed id ("name-2").

With no options every value is prompted for, starting with the provider.

Interactive model picker:
  Up / Down     Move
  Space         Toggle current model
  Enter         Confirm selection
  Ctrl+C        Cancel
`);

}
