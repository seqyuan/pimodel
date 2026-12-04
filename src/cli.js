#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { stdin as input, stdout as output } from "node:process";
import { cancel, confirm, isCancel, multiselect, password, select, text } from "@clack/prompts";
import {
  CancelledError,
  EndOfInputError,
  UsageError,
  createLineFeed,
  formatModelDescription,
  parseArgs,
  parseModelSelection,
  printModelTable,
  validateAnswer,
  validateBaseUrl,
  validateProviderName
} from "./cli-helpers.js";
import {
  DEFAULT_API,
  deriveProviderBaseUrl,
  detectProviderConflict,
  fetchModelsResult,
  getDefaultCatalogPath,
  importModels,
  maskSecret,
  normalizeBaseUrl,
  readModelsConfig,
  readPiCatalog,
  resolveConfigPath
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
  if (error?.code === "SETTINGS_CONFLICT") {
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
    const preset = await resolvePresetChoice(options);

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
    const credentialOnly = options.credentialOnly ?? Boolean(preset?.builtIn);

    if (credentialOnly) {
      const result = await importModels({
        provider,
        baseUrl,
        apiKey,
        api,
        compat: preset?.compat,
        configPath: options.configPath,
        dryRun: options.dryRun,
        replaceExisting: options.replaceExisting,
        credentialOnly: true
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

    await resolveSettingsConflict({
      options,
      provider,
      requestedBaseUrl: baseUrl,
      discoveredEndpoint: discovery.endpoint
    });

    const selection = await chooseModels(discovery.models, options);

    const result = await importModels({
      baseUrl,
      apiKey,
      provider,
      api,
      compat: preset?.compat,
      catalog: await readPiCatalog(getDefaultCatalogPath(), (message) => console.error(`- ${message}`)),
      configPath: options.configPath,
      dryRun: options.dryRun,
      replaceExisting: options.replaceExisting,
      allowSettingsChange: options.allowSettingsChange,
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

/**
 * Picks a known provider when the user did not name one. Custom endpoints keep
 * the old behaviour: `--base-url` or a typed URL.
 */
async function resolvePresetChoice(options) {
  if (options.preset !== undefined) {
    const preset = resolvePreset(options.preset);
    if (!preset) {
      throw new UsageError(`Unknown preset: ${options.preset} (available: ${presetNames().join(", ")})`);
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

function printSummary(result) {
  const action = result.createdProvider ? "created" : "updated";
  const matched = result.matchedBy === "name" || result.matchedBy === "new" ? "" : ` (matched by ${result.matchedBy})`;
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

  console.error(
    `selected: ${result.selectedModels.length} | added: ${result.addedModels.length} | ` +
    `updated: ${result.updatedModels.length} | skipped: ${result.skippedModels.length}`
  );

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
 * `mergeProviderConfig` matches an existing provider by name before it looks
 * at the base URL, so a duplicated name silently rebinds the stored endpoint
 * and API key. This asks a human to confirm that rebind before any model
 * picking happens. Scripted runs get the hard error from the core instead.
 */
async function resolveSettingsConflict({ options, provider, requestedBaseUrl, discoveredEndpoint }) {
  if (options.allowSettingsChange) {
    return;
  }

  const providerBaseUrl = discoveredEndpoint
    ? deriveProviderBaseUrl(requestedBaseUrl, discoveredEndpoint, options.api ?? DEFAULT_API)
    : normalizeBaseUrl(requestedBaseUrl);
  const config = await readModelsConfig(resolveConfigPath(options.configPath));
  const conflict = detectProviderConflict(config, {
    provider,
    baseUrl: providerBaseUrl,
    baseUrlAliases: [requestedBaseUrl],
    apiKey: options.apiKey
  });

  // A dry run previews the rebind in the summary; non-TTY runs get the error.
  if (!conflict || options.dryRun || !isInteractive()) {
    return;
  }

  console.error("\nThis provider name is already bound to a different endpoint:");
  console.error(`  provider : ${conflict.providerName}`);
  console.error(`  stored   : ${conflict.storedBaseUrl}`);
  console.error(`  supplied : ${conflict.requestedBaseUrl}`);
  if (conflict.apiKeyChanges) {
    console.error(`  apiKey   : ${maskSecret(conflict.storedApiKey)} -> ${maskSecret(conflict.requestedApiKey ?? "")}`);
  }
  if (conflict.existingModelCount > 0) {
    console.error(`  models   : ${conflict.existingModelCount} stored from the old endpoint will be kept`);
  }

  const answer = await confirm({
    message: `Rebind "${conflict.providerName}" to the new endpoint?`,
    initialValue: false
  });

  if (isCancel(answer)) {
    cancel("Cancelled");
    throw new CancelledError();
  }

  if (!answer) {
    console.error(
      `Aborted: nothing was written. Re-run with --allow-settings-change to rebind "${conflict.providerName}", ` +
      `or with --provider ${conflict.providerName}-2 to keep both providers.`
    );
    throw new CancelledError();
  }

  options.allowSettingsChange = true;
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
  if (options.all) {
    return { allModels: true };
  }
  if (options.models !== undefined) {
    return parseModelSelection(options.models);
  }

  if (!isInteractive()) {
    printModelTable(models);
    const answer = await askText({
      message: "Models to import (all, numbers, ranges, or model IDs)",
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
  pimodel [options]

Options:
  --base-url <url>    Provider base URL (e.g. https://api.openai.com/v1)
  --api-key <key>     API key; omit or pass "" for providers without auth
  --provider <name>   PI provider name to create or update
  --api <api>         PI API for the provider (default ${DEFAULT_API})
  --models <list>     "all", numbers ("1,3"), ranges ("1-5"), or model IDs
  --all               Import every discovered model
  --config <path>     Alternate models.json path
  --preset <name>     Known provider (${presetNames().join(", ")}); skips the base URL prompt
  --credential-only   Write only the apiKey and keep pi's own catalog models
  --dry-run           Print the plan and write nothing
  --replace           Overwrite metadata of models that already exist
  --allow-settings-change
                      Rebind an existing provider name to a different base URL
  --no-enrich         Skip per-model detail endpoints
  --help, -h          Show help
  --version, -v       Show version

With no options every value is prompted for. Supplying --base-url and
--provider runs the import without any prompts.

Interactive model picker:
  Up / Down     Move
  Space         Toggle current model
  Enter         Confirm selection
  Ctrl+C        Cancel

Large model catalogs are shown in a scrollable, paginated list.
`);
}
