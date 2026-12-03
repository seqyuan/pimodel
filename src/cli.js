#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { stdin as input, stdout as output } from "node:process";
import { cancel, isCancel, multiselect, password, select, text } from "@clack/prompts";
import { DEFAULT_API, fetchModelsResult, importModels, normalizeBaseUrl } from "./core.js";

const { version: VERSION } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const VALUE_FLAGS = new Map([
  ["--base-url", "baseUrl"],
  ["--api-key", "apiKey"],
  ["--provider", "provider"],
  ["--api", "api"],
  ["--models", "models"],
  ["--config", "configPath"]
]);

const BOOLEAN_FLAGS = new Map([
  ["--all", "all"],
  ["--dry-run", "dryRun"],
  ["--replace", "replaceExisting"],
  ["--no-enrich", "noEnrich"]
]);

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

class CancelledError extends Error {
  constructor(message = "Cancelled") {
    super(message);
    this.name = "CancelledError";
  }
}

class EndOfInputError extends Error {
  constructor(message) {
    super(message);
    this.name = "EndOfInputError";
  }
}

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

function parseArgs(argv) {
  const options = {};

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (arg === "--version" || arg === "-v") {
      options.version = true;
      continue;
    }

    const booleanKey = BOOLEAN_FLAGS.get(arg);
    if (booleanKey) {
      options[booleanKey] = true;
      continue;
    }

    const separator = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const flag = separator === -1 ? arg : arg.slice(0, separator);
    const valueKey = VALUE_FLAGS.get(flag);
    if (valueKey) {
      let value = arg.slice(separator + 1);
      if (separator === -1) {
        index += 1;
        value = argv[index];
      }
      if (value === undefined) {
        throw new UsageError(`${flag} requires a value`);
      }
      options[valueKey] = value;
      continue;
    }

    throw new UsageError(`Unknown option: ${arg}`);
  }

  return options;
}

async function runImport(options) {
  try {
    const baseUrl = options.baseUrl ?? await askText({
      message: "Base URL",
      placeholder: "https://api.openai.com/v1",
      validate: validateBaseUrl
    });
    const apiKey = options.apiKey ?? await resolveApiKey(options);
    const provider = options.provider ?? await askText({
      message: "Provider name",
      placeholder: "openai",
      validate: validateProviderName
    });

    console.error("\nFetching models...");
    const discovery = await fetchModelsResult(baseUrl, apiKey, (message) => console.error(`- ${message}`));

    if (discovery.models.length === 0) {
      throw new Error("The provider returned an empty model list");
    }

    const selection = await chooseModels(discovery.models, options);

    const result = await importModels({
      baseUrl,
      apiKey,
      provider,
      api: options.api,
      configPath: options.configPath,
      dryRun: options.dryRun,
      replaceExisting: options.replaceExisting,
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
  const matched = result.matchedBy === "name" || result.matchedBy === "new" ? "" : ` (matched by ${result.matchedBy})`;
  console.error(`\n${action} provider: ${result.matchedProvider}${matched}`);
  console.error(`config: ${result.configPath}`);

  if (normalizeBaseUrl(result.baseUrl) !== normalizeBaseUrl(result.requestedBaseUrl)) {
    console.error(`baseUrl: ${result.baseUrl} (adjusted from ${result.requestedBaseUrl}; PI appends /chat/completions)`);
  } else {
    console.error(`baseUrl: ${result.baseUrl}`);
  }

  console.error(
    `selected: ${result.selectedModels.length} | added: ${result.addedModels.length} | ` +
    `updated: ${result.updatedModels.length} | skipped: ${result.skippedModels.length}`
  );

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

function parseModelSelection(value) {
  const parts = String(value).split(/[,\s]+/).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0 || parts.some((part) => part.toLowerCase() === "all")) {
    return { allModels: true };
  }

  const modelIndexes = [];
  const modelIds = [];

  for (const part of parts) {
    const range = /^(\d+)-(\d+)$/.exec(part);
    if (range) {
      const start = Number.parseInt(range[1], 10);
      const end = Number.parseInt(range[2], 10);
      if (start > end) {
        throw new UsageError(`Invalid model range: ${part}`);
      }
      for (let index = start; index <= end; index += 1) {
        modelIndexes.push(index);
      }
      continue;
    }

    if (/^\d+$/.test(part)) {
      modelIndexes.push(Number.parseInt(part, 10));
    } else {
      modelIds.push(part);
    }
  }

  return { modelIndexes, modelIds };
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

function printModelTable(models) {
  console.error(`\nAvailable models (${models.length}):`);
  for (const [index, model] of models.entries()) {
    const description = formatModelDescription(model);
    console.error(`${String(index + 1).padStart(3, " ")}. ${model.id}${description ? ` - ${description}` : ""}`);
  }
  console.error("");
}

function formatModelDescription(model) {
  const parts = [
    model.ownedBy || undefined,
    model.contextWindow ? `ctx=${model.contextWindow}` : undefined,
    model.maxTokens ? `out=${model.maxTokens}` : undefined
  ].filter(Boolean);

  return parts.join(" | ");
}

function getModelPageSize() {
  const rows = output.rows ?? 24;
  return Math.max(7, Math.min(18, rows - 8));
}

function isInteractive() {
  return Boolean(input.isTTY && output.isTTY);
}

/**
 * Buffered line reader for non-TTY stdin.
 *
 * A `question()`-per-prompt readline (or one readline per prompt) loses the
 * lines that were already buffered when stdin is a pipe, so
 * `printf 'url\nkey\nname\nall\n' | pimodel` used to hang on the second prompt.
 * Reading every line into a queue fixes that.
 */
function getLineFeed() {
  if (lineFeed) {
    return lineFeed;
  }

  const queue = [];
  let waiter;
  let closed = false;
  const eofMessage = "stdin closed before every prompt was answered; pass --base-url, --provider, and --api-key to skip prompts";
  const rl = createInterface({ input, terminal: false });

  rl.on("line", (line) => {
    if (waiter) {
      const pending = waiter;
      waiter = undefined;
      pending.resolve(line);
      return;
    }
    queue.push(line);
  });

  rl.on("close", () => {
    closed = true;
    if (waiter) {
      const pending = waiter;
      waiter = undefined;
      pending.reject(new EndOfInputError(eofMessage));
    }
  });

  lineFeed = {
    next(promptText) {
      if (promptText) {
        process.stderr.write(promptText);
      }
      if (queue.length > 0) {
        return Promise.resolve(queue.shift());
      }
      if (closed) {
        return Promise.reject(new EndOfInputError(eofMessage));
      }
      return new Promise((resolve, reject) => {
        waiter = { resolve, reject };
      });
    },
    close() {
      rl.close();
      lineFeed = undefined;
    }
  };

  return lineFeed;
}

function closePrompts() {
  lineFeed?.close();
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

function validateAnswer(value, { message, validate, allowEmpty }) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed && !allowEmpty) {
    return `${message} is required`;
  }
  return validate?.(trimmed);
}

function validateBaseUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "Base URL must start with http:// or https://";
    }
  } catch {
    return "Enter a valid URL, e.g. https://api.openai.com/v1";
  }
  return undefined;
}

function validateProviderName(value) {
  if (!/^[A-Za-z0-9._-]+$/.test(value)) {
    return "Provider name may only contain letters, digits, dots, dashes, and underscores";
  }
  return undefined;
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
  --dry-run           Print the plan and write nothing
  --replace           Overwrite metadata of models that already exist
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
