import { createInterface } from "node:readline";

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

export class CancelledError extends Error {
  constructor(message = "Cancelled") {
    super(message);
    this.name = "CancelledError";
  }
}

export class EndOfInputError extends Error {
  constructor(message) {
    super(message);
    this.name = "EndOfInputError";
  }
}

const VALUE_FLAGS = new Map([
  ["--base-url", "baseUrl"],
  ["--api-key", "apiKey"],
  ["--provider", "provider"],
  ["--api", "api"],
  ["--models", "models"],
  ["--config", "configPath"]
]);

const BOOLEAN_FLAGS = new Map([
  ["--dry-run", "dryRun"],
  ["--no-enrich", "noEnrich"]
]);

// Flags that 0.5.0 folded into the declarative model: they still parse, so
// existing scripts keep working, but they are no longer documented.
const DEPRECATED_BOOLEAN_FLAGS = new Map([
  ["--all", (options) => {
    options.models ??= "all";
    return "--all is now --models all";
  }],
  ["--credential-only", (options) => {
    options.models ??= "none";
    return "--credential-only is now --models none";
  }],
  ["--replace", () => "--replace is now the default (model metadata is always reconciled)"],
  ["--allow-settings-change", () => "--allow-settings-change is now the default (settings are always overwritten)"]
]);

export function parseArgs(argv) {
  const options = {};
  const deprecations = [];
  let positional;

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

    const deprecatedBoolean = DEPRECATED_BOOLEAN_FLAGS.get(arg);
    if (deprecatedBoolean) {
      deprecations.push(deprecatedBoolean(options));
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

    // Hidden alias for the positional preset argument.
    if (flag === "--preset") {
      const value = separator === -1 ? argv[++index] : arg.slice(separator + 1);
      if (value === undefined) {
        throw new UsageError("--preset requires a value");
      }
      options.preset = value;
      deprecations.push("--preset is now a positional argument, e.g. `pimodel bailian`");
      continue;
    }

    if (!arg.startsWith("-")) {
      if (positional !== undefined) {
        throw new UsageError(`Only one provider preset may be named, got "${positional}" and "${arg}"`);
      }
      positional = arg;
      continue;
    }

    throw new UsageError(`Unknown option: ${arg}`);
  }

  if (positional !== undefined) {
    options.preset = positional;
  }
  if (deprecations.length > 0) {
    options.deprecations = deprecations;
  }

  return options;
}

/** `none` means "leave the stored model list alone" (credential-only writes). */
export function parseModelsFlag(value) {
  if (value === undefined) {
    return undefined;
  }
  if (String(value).trim().toLowerCase() === "none") {
    return { skipModels: true };
  }
  return parseModelSelection(value);
}

export function parseModelSelection(value) {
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

export function validateAnswer(value, { message, validate, allowEmpty }) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed && !allowEmpty) {
    return `${message} is required`;
  }
  return validate?.(trimmed);
}

export function validateBaseUrl(value) {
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

export function validateProviderName(value) {
  if (!/^[A-Za-z0-9._-]+$/.test(value)) {
    return "Provider name may only contain letters, digits, dots, dashes, and underscores";
  }
  return undefined;
}

export function formatModelDescription(model) {
  const parts = [
    model.ownedBy || undefined,
    model.contextWindow ? `ctx=${model.contextWindow}` : undefined,
    model.maxTokens ? `out=${model.maxTokens}` : undefined
  ].filter(Boolean);

  return parts.join(" | ");
}

export function printModelTable(models) {
  console.error(`\nAvailable models (${models.length}):`);
  for (const [index, model] of models.entries()) {
    const description = formatModelDescription(model);
    console.error(`${String(index + 1).padStart(3, " ")}. ${model.id}${description ? ` - ${description}` : ""}`);
  }
  console.error("");
}

/**
 * Buffered line reader for non-TTY stdin.
 *
 * A `question()`-per-prompt readline (or one readline per prompt) loses the
 * lines that were already buffered when stdin is a pipe, so
 * `printf 'url\nkey\nname\nall\n' | pimodel` used to hang on the second prompt.
 * Reading every line into a queue fixes that.
 *
 * `createInterface` is injectable so tests can drive the reader with a fake
 * emitter instead of a real TTY.
 */
export function createLineFeed(input, { eofMessage, onPrompt = () => {}, createInterface: createInterfaceImpl = createInterface } = {}) {
  const queue = [];
  let waiter;
  let closed = false;
  const rl = createInterfaceImpl({ input, terminal: false });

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

  return {
    next(promptText) {
      if (promptText) {
        onPrompt(promptText);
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
    }
  };
}
