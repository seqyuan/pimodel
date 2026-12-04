import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";

export const MODELS_SCHEMA_URL = "https://pi.dev/schemas/models.schema.json";
export const DEFAULT_API = "openai-completions";
export const DEFAULT_DETAIL_CONCURRENCY = 4;

const DEFAULT_PI_CONFIG_RELATIVE_PATH = ".pi/agent/models.json";

/**
 * pi keeps the catalog it merged from its bundle and pi.dev in models-store.json.
 * It is a private cache, so it is only ever read, never written, and every parse
 * failure degrades to "no catalog" instead of an error.
 */
const PI_CATALOG_FILENAME = "models-store.json";

// Catalog fields worth copying. `cost` is all-or-nothing: the schema requires
// every sub-field once the object exists.
const CATALOG_COST_FIELDS = ["input", "output", "cacheRead", "cacheWrite"];
const CATALOG_COPY_FIELDS = ["reasoning", "input", "thinkingLevelMap", "compat", "promptCache", "inputLimits"];

// Model ids for which no authoritative limits were returned. Values are
// intentionally conservative: under-estimating a context window only makes PI
// compact earlier, while over-estimating it produces rejected requests.
const MODEL_ESTIMATES = [
  { match: /^gpt-3\.5/, contextWindow: 16385, maxTokens: 4096 },
  { match: /gpt-4\.1|gpt-4o|gpt-4-turbo|gpt-4\.5|^gpt-5/, contextWindow: 128000, maxTokens: 16384 },
  { match: /^gpt-4/, contextWindow: 8192, maxTokens: 8192 },
  { match: /claude/, contextWindow: 200000, maxTokens: 16000 },
  { match: /deepseek/, contextWindow: 65536, maxTokens: 8192 },
  { match: /qwen/, contextWindow: 128000, maxTokens: 8192 },
  { match: /llama/, contextWindow: 8192, maxTokens: 4096 }
];

const CONSERVATIVE_FALLBACK = { contextWindow: 8192, maxTokens: 4096 };

const REASONING_PATTERNS = [/thinking/, /reasoning/, /^o\d/, /deepseek-r\d/, /qwq/, /reasoner/];

const CONTEXT_WINDOW_KEYS = [
  "contextWindow",
  "context_window",
  "context_length",
  "contextLength",
  "max_context_length",
  "maxContextLength",
  "max_model_len",
  "model_max_length",
  "input_token_limit",
  "max_input_tokens",
  "maxInputTokens",
  "num_ctx",
  "n_ctx"
];

const MAX_TOKENS_KEYS = [
  "maxTokens",
  "max_tokens",
  "max_output_tokens",
  "maxOutputTokens",
  "max_completion_tokens",
  "maxCompletionTokens",
  "output_token_limit",
  "completion_token_limit"
];

// Containers that describe requests, usage, or pricing rather than hard limits.
// Skipping them avoids reading e.g. `usage.max_tokens` as a model limit.
const LIMIT_SEARCH_SKIP_KEYS = new Set([
  "usage",
  "pricing",
  "price",
  "parameters",
  "defaultparameters",
  "defaults",
  "supportedparameters",
  "request",
  "requests",
  "sample",
  "samples",
  "params",
  "samplingparams"
]);

// Modalities and capabilities are reported under different names by different
// gateways. Only the text/image enum that pi accepts is derived from them;
// audio and video support have no representation in models.json.
const INPUT_MODALITY_KEYS = [
  "input_modalities",
  "inputModalities",
  "modalities",
  "supported_input_modalities",
  "input_types",
  "inputTypes"
];

const VISION_FLAG_KEYS = [
  "supports_vision",
  "supportsVision",
  "vision",
  "supports_image_input",
  "supportsImageInput",
  "image_input",
  "imageInput",
  "multimodal",
  "supports_multimodal"
];

const REASONING_FLAG_KEYS = [
  "reasoning",
  "supports_reasoning",
  "supportsReasoning",
  "reasoning_support",
  "supports_thinking",
  "supportsThinking",
  "thinking"
];

// Model-id fallbacks for endpoints that advertise neither modalities nor
// capabilities. Kept to families that are unambiguously image-capable, because
// claiming image input for a text-only model makes pi attach images the
// endpoint then rejects.
const VISION_MODEL_PATTERNS = [
  /(^|[-_/])vl([-_]|$)/,
  /(^|[-_/])vision([-_]|$)/,
  /(^|[-_/])omni([-_]|$)/,
  /^gpt-4o|^gpt-4\.1|^gpt-4-turbo|^gpt-4\.5|^gpt-5/,
  /^o[1-9]([-_]|$)/,
  /claude/,
  /gemini/,
  /llava|pixtral|internvl|minicpm-v|molmo/,
  /glm-4\.?[05]?v|qwen[0-9.]*-vl/
];

const MAX_LIMIT_SEARCH_DEPTH = 4;

export function resolveConfigPath(configPath) {
  if (!configPath) {
    return getDefaultModelsConfigPath();
  }
  const trimmed = String(configPath).trim();
  if (trimmed === "~") {
    return homedir();
  }
  if (trimmed.startsWith("~/")) {
    return join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function getDefaultModelsConfigPath() {
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim();
  if (agentDir) {
    return join(agentDir, "models.json");
  }
  return join(homedir(), DEFAULT_PI_CONFIG_RELATIVE_PATH);
}

/** Same agent directory as models.json, holding pi's merged model catalog. */
export function getDefaultCatalogPath() {
  return join(dirname(getDefaultModelsConfigPath()), PI_CATALOG_FILENAME);
}

/**
 * Reads pi's catalog into a model-id index. Keys are the raw id and its lowercase
 * form, so `DeepSeek-V4-Pro` and `deepseek-v4-pro` both match. Returns `undefined`
 * when the file is missing or unparseable.
 */
export async function readPiCatalog(catalogPath = getDefaultCatalogPath(), log = () => {}) {
  let content;
  try {
    content = await readFile(catalogPath, "utf8");
  } catch {
    return undefined;
  }

  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    log(`ignoring unreadable catalog ${catalogPath}`);
    return undefined;
  }

  if (!isRecord(parsed)) {
    return undefined;
  }

  const byModelId = new Map();
  const providers = {};

  for (const [providerId, value] of Object.entries(parsed)) {
    const models = Array.isArray(value) ? value : Array.isArray(value?.models) ? value.models : undefined;
    if (!models || models.length === 0) {
      continue;
    }
    providers[providerId] = models;
    for (const model of models) {
      if (!isRecord(model) || typeof model.id !== "string") {
        continue;
      }
      byModelId.set(model.id, model);
      byModelId.set(model.id.toLowerCase(), model);
    }
  }

  if (byModelId.size === 0) {
    return undefined;
  }

  return { path: catalogPath, providers, byModelId };
}

export function findCatalogModel(catalog, modelId) {
  if (!catalog || typeof modelId !== "string") {
    return undefined;
  }
  return catalog.byModelId.get(modelId) ?? catalog.byModelId.get(modelId.toLowerCase());
}

/**
 * Fills limits the endpoint did not report and copies capability metadata the
 * endpoint cannot express. Endpoint answers always win; the catalog only fills
 * gaps. Returns `{ model, fields }` so the CLI can report the provenance.
 */
export function applyCatalogMetadata(model, catalogEntry) {
  if (!isRecord(catalogEntry)) {
    return { model, fields: [] };
  }

  const next = { ...model };
  const fields = [];

  for (const key of ["contextWindow", "maxTokens"]) {
    if (next[key] === undefined && typeof catalogEntry[key] === "number" && catalogEntry[key] > 0) {
      next[key] = Math.trunc(catalogEntry[key]);
      fields.push(key);
    }
  }

  for (const key of CATALOG_COPY_FIELDS) {
    if (next[key] === undefined && catalogEntry[key] !== undefined) {
      next[key] = catalogEntry[key];
      fields.push(key);
    }
  }

  if (next.cost === undefined && isRecord(catalogEntry.cost)
      && CATALOG_COST_FIELDS.every((key) => typeof catalogEntry.cost[key] === "number")) {
    next.cost = { ...catalogEntry.cost };
    fields.push("cost");
  }

  return { model: next, fields };
}

export function normalizeBaseUrl(baseUrl) {
  return String(baseUrl ?? "").trim().replace(/\/+$/, "");
}

export function getModelListEndpoints(baseUrl) {
  const normalized = normalizeBaseUrl(baseUrl);
  const endpoints = [];
  if (/\/models$/.test(normalized)) {
    // The user pasted a full model-list URL instead of a base URL.
    endpoints.push(normalized);
  }
  // A base URL that already carries /v1 would otherwise probe /v1/v1/models,
  // which only adds a guaranteed 404 to the log.
  if (!/\/v1$/.test(normalized)) {
    endpoints.push(`${normalized}/v1/models`);
  }
  endpoints.push(
    `${normalized}/models`,
    `${normalized}/api/models`,
    `${normalized}/api/tags`
  );
  return unique(endpoints);
}

/**
 * PI sends requests to `${baseUrl}/chat/completions` for openai-completions, so
 * the stored baseUrl must carry the `/v1` prefix when the provider exposes one.
 * Discovery often succeeds on `/v1/models` for a base URL that does not include
 * it, which would otherwise produce a models.json that cannot be used.
 */
export function deriveProviderBaseUrl(userBaseUrl, endpoint, api = DEFAULT_API) {
  const normalized = normalizeBaseUrl(userBaseUrl);
  if (api !== DEFAULT_API) {
    return normalized;
  }
  if (endpoint && /\/models$/.test(normalized) && endpoint === normalized) {
    return normalized.replace(/\/models$/, "");
  }
  if (/\/v1$/.test(normalized)) {
    return normalized;
  }
  if (endpoint === `${normalized}/v1/models` || endpoint === `${normalized}/api/tags`) {
    return `${normalized}/v1`;
  }
  return normalized;
}

export async function fetchModels(baseUrl, apiKey = "", log = () => {}) {
  const { models } = await fetchModelsResult(baseUrl, apiKey, log);
  return models;
}

export async function fetchModelsResult(baseUrl, apiKey = "", log = () => {}) {
  const headers = buildHeaders(apiKey);
  const attempts = [];

  for (const endpoint of getModelListEndpoints(baseUrl)) {
    try {
      log(`Trying ${endpoint}`);
      const response = await fetch(endpoint, {
        method: "GET",
        headers,
        redirect: "follow",
        signal: AbortSignal.timeout(30000)
      });

      if (response.status === 200) {
        const payload = await response.json();
        log(`Connected ${endpoint}`);
        return { models: parseModelList(payload), endpoint, attempts };
      }

      attempts.push({ endpoint, status: response.status, detail: await readRemoteErrorDetail(response) });
      if (response.status !== 404) {
        log(`Status ${response.status} from ${endpoint}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      attempts.push({ endpoint, error: message });
      log(`Failed ${endpoint}: ${message}`);
    }
  }

  throw buildDiscoveryError(baseUrl, attempts);
}

/** Pulls the provider's own explanation out of a failed response. */
async function readRemoteErrorDetail(response) {
  try {
    const text = (await response.text()).slice(0, 2000);
    if (!text) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(text);
      const message = parsed?.error?.message ?? parsed?.error?.code ?? parsed?.message;
      if (typeof message === "string" && message.trim()) {
        return message.trim().slice(0, 300);
      }
    } catch {
      // Not JSON: fall through to the raw body.
    }
    return text.replace(/\s+/g, " ").trim().slice(0, 300);
  } catch {
    return undefined;
  }
}

function buildDiscoveryError(baseUrl, attempts) {
  const rejected = attempts.find((attempt) => attempt.status === 401 || attempt.status === 403);
  if (rejected) {
    const reason = rejected.detail ? `: ${rejected.detail}` : "";
    return new Error(
      `Authentication rejected (HTTP ${rejected.status}) at ${rejected.endpoint}${reason}\n` +
      "Check the API key, and that it belongs to the same region as the endpoint."
    );
  }
  const detail = attempts
    .map((attempt) => (attempt.status ? `${attempt.endpoint} -> HTTP ${attempt.status}` : `${attempt.endpoint} -> ${attempt.error}`))
    .join("; ");
  return new Error(`Could not fetch the model list from ${normalizeBaseUrl(baseUrl)} (tried ${attempts.length} endpoints: ${detail})`);
}

export function parseModelList(payload) {
  const modelsData = getModelsData(payload);
  const models = [];
  const seen = new Set();

  for (const item of modelsData) {
    const model = normalizeModelEntry(item);
    if (!model || seen.has(model.id)) {
      continue;
    }
    seen.add(model.id);
    models.push(model);
  }

  return models;
}

function normalizeModelEntry(item) {
  if (typeof item === "string") {
    const id = item.trim();
    return id ? { id, name: id, ownedBy: "unknown" } : undefined;
  }

  if (!isRecord(item)) {
    return undefined;
  }

  const id = getStringField(item, ["id", "model_id", "name", "model"]);
  if (!id) {
    return undefined;
  }

  return {
    id,
    name: getStringField(item, ["name"]) ?? id,
    ownedBy: getStringField(item, ["owned_by", "ownedBy"]) ?? "unknown",
    ...extractModelLimits(item),
    ...extractModelCapabilities(item)
  };
}

export function selectModels(models, options = {}) {
  const hasExplicitSelection = Boolean(options.modelIds?.length || options.modelIndexes?.length);
  if (options.allModels || !hasExplicitSelection) {
    return [...models];
  }

  const selected = new Map();
  const outOfRange = [];

  for (const index of options.modelIndexes ?? []) {
    const model = models[index - 1];
    if (!model) {
      outOfRange.push(index);
      continue;
    }
    selected.set(model.id, model);
  }

  if (outOfRange.length > 0) {
    const plural = models.length === 1 ? "" : "s";
    throw new Error(
      `Model number out of range: ${outOfRange.join(", ")} (the catalog has ${models.length} model${plural})`
    );
  }

  const modelById = new Map(models.map((model) => [model.id, model]));
  for (const id of options.modelIds ?? []) {
    const model = modelById.get(id);
    if (!model) {
      throw new Error(`Model not found: ${id}`);
    }
    selected.set(model.id, model);
  }

  if (selected.size === 0) {
    throw new Error("No models selected");
  }

  return Array.from(selected.values());
}

export async function enrichModelsWithRemoteMetadata(baseUrl, apiKey, models, log = () => {}, options = {}) {
  const enriched = models.map((model) => ({ ...model }));
  const needDetail = enriched.filter((model) => model.contextWindow === undefined || model.maxTokens === undefined);

  if (needDetail.length === 0) {
    return enriched;
  }

  log(`Trying model detail endpoints for ${needDetail.length} selected model(s)`);

  const requested = Number.isFinite(options.concurrency) ? Math.trunc(options.concurrency) : DEFAULT_DETAIL_CONCURRENCY;
  const concurrency = Math.max(1, Math.min(requested, needDetail.length));
  let cursor = 0;

  const worker = async () => {
    while (cursor < needDetail.length) {
      const model = needDetail[cursor];
      cursor += 1;
      const detail = await fetchModelDetail(baseUrl, apiKey ?? "", model.id);
      if (!detail) {
        continue;
      }
      const limits = extractModelLimits(detail);
      model.contextWindow ??= limits.contextWindow;
      model.maxTokens ??= limits.maxTokens;
      const capabilities = extractModelCapabilities(detail);
      model.input ??= capabilities.input;
      model.reasoning ??= capabilities.reasoning;
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  return enriched;
}

export async function fetchModelDetail(baseUrl, apiKey, modelId) {
  const headers = buildHeaders(apiKey);
  const normalized = normalizeBaseUrl(baseUrl);
  const encodedModelId = encodeURIComponent(modelId);
  const getEndpoints = unique([
    `${normalized}/v1/models/${encodedModelId}`,
    `${normalized}/models/${encodedModelId}`,
    `${normalized}/api/models/${encodedModelId}`
  ]);

  for (const endpoint of getEndpoints) {
    try {
      const response = await fetch(endpoint, {
        method: "GET",
        headers,
        redirect: "follow",
        signal: AbortSignal.timeout(15000)
      });
      if (response.status === 200) {
        const data = await response.json();
        if (isRecord(data)) {
          return data;
        }
      }
    } catch {
      // Try the next detail endpoint.
    }
  }

  try {
    const response = await fetch(`${normalized}/api/show`, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json"
      },
      body: JSON.stringify({ name: modelId }),
      signal: AbortSignal.timeout(15000)
    });
    if (response.status === 200) {
      const data = await response.json();
      if (isRecord(data)) {
        return data;
      }
    }
  } catch {
    // Ollama detail endpoint is optional.
  }

  return undefined;
}

export function convertToPiModels(models, includeProviderPrefix = false, provider) {
  return models.map((model) => {
    const fallback = estimateModelParams(model.id);
    const id = includeProviderPrefix && provider ? `${provider}/${model.id}` : model.id;
    const piModel = {
      id,
      name: model.name ?? model.id,
      contextWindow: model.contextWindow ?? fallback.contextWindow,
      maxTokens: model.maxTokens ?? fallback.maxTokens
    };

    const input = inferModelInput(model);
    // pi defaults to ["text"], so only image support needs to be written.
    if (input?.includes("image")) {
      piModel.input = ["text", "image"];
    }

    if (model.reasoning ?? fallback.reasoning) {
      piModel.reasoning = true;
    }

    // Copied from pi's own catalog when the endpoint could not express them.
    for (const key of ["thinkingLevelMap", "promptCache", "inputLimits", "compat"]) {
      if (model[key] !== undefined) {
        piModel[key] = model[key];
      }
    }
    if (isRecord(model.cost) && CATALOG_COST_FIELDS.every((key) => typeof model.cost[key] === "number")) {
      piModel.cost = { ...model.cost };
    }

    return piModel;
  });
}

export async function importModels(options = {}, log = () => {}) {
  const provider = typeof options.provider === "string" ? options.provider.trim() : "";
  if (!provider) {
    throw new Error("Provider name is required");
  }

  const requestedBaseUrl = normalizeBaseUrl(options.baseUrl);
  if (!requestedBaseUrl) {
    throw new Error("Base URL is required");
  }

  const api = options.api ?? DEFAULT_API;
  const configPath = resolveConfigPath(options.configPath);

  // `--models none` writes the connection settings only. No discovery, and the
  // stored model list is left untouched so pi's catalog stays authoritative.
  if (options.skipModels) {
    const existingConfig = await readModelsConfig(configPath);
    const update = mergeProviderConfig(existingConfig, {
      provider,
      presetId: options.presetId,
      baseUrl: requestedBaseUrl,
      apiKey: options.apiKey,
      api,
      compat: options.compat,
      skipModels: true,
      models: []
    });

    const nextConfig = update.config.$schema
      ? update.config
      : { $schema: MODELS_SCHEMA_URL, ...update.config };

    let backupPath;
    if (!options.dryRun) {
      ({ backupPath } = await writeModelsConfig(configPath, nextConfig));
    }

    return {
      configPath,
      provider,
      matchedProvider: update.providerName,
      matchedBy: update.matchedBy,
      requestedBaseUrl,
      baseUrl: requestedBaseUrl,
      fetchedModels: [],
      selectedModels: [],
      piModels: [],
      estimatedModels: [],
      credentialOnly: true,
      catalogFields: new Map(),
      addedModels: [],
      updatedModels: [],
      removedModels: [],
      warnings: update.warnings,
      createdProvider: update.createdProvider,
      backupPath,
      dryRun: Boolean(options.dryRun)
    };
  }

  const discovery = Array.isArray(options.fetchedModels)
    ? { models: options.fetchedModels, endpoint: options.discoveredEndpoint }
    : await fetchModelsResult(requestedBaseUrl, options.apiKey ?? "", log);

  if (discovery.models.length === 0) {
    throw new Error("The provider returned an empty model list");
  }

  const baseUrl = discovery.endpoint
    ? deriveProviderBaseUrl(requestedBaseUrl, discovery.endpoint, api)
    : requestedBaseUrl;

  const selectedModels = selectModels(discovery.models, options);
  const remoteModels = options.enrich === false
    ? selectedModels.map((model) => ({ ...model }))
    : await enrichModelsWithRemoteMetadata(baseUrl, options.apiKey, selectedModels, log);

  const catalogFields = new Map();
  const enrichedModels = options.catalog
    ? remoteModels.map((model) => {
        const { model: next, fields } = applyCatalogMetadata(model, findCatalogModel(options.catalog, model.id));
        if (fields.length > 0) {
          catalogFields.set(next.id, fields);
        }
        return next;
      })
    : remoteModels;

  let piModels = convertToPiModels(enrichedModels, options.includeProviderPrefix, provider);

  // A provider-level compat already covers every model, so an identical copy on
  // the model adds no meaning. Only exact matches are dropped.
  if (options.compat) {
    piModels = piModels.map((model) => {
      if (model.compat && sameJson(model.compat, options.compat)) {
        const { compat, ...rest } = model;
        return rest;
      }
      return model;
    });
  }

  // Where each limit came from decides whether it may overwrite a stored value.
  const modelSources = new Map();
  for (const model of enrichedModels) {
    modelSources.set(model.id, {
      contextWindow: model.contextWindow === undefined ? "estimated" : "sourced",
      maxTokens: model.maxTokens === undefined ? "estimated" : "sourced"
    });
  }

  const estimatedModels = describeEstimatedModels(enrichedModels);
  const existingConfig = await readModelsConfig(configPath);
  const update = mergeProviderConfig(existingConfig, {
    provider,
    presetId: options.presetId,
    baseUrl,
    baseUrlAliases: [requestedBaseUrl],
    apiKey: options.apiKey,
    api,
    compat: options.compat,
    models: piModels,
    modelSources
  });

  const nextConfig = update.config.$schema
    ? update.config
    : { $schema: MODELS_SCHEMA_URL, ...update.config };

  let backupPath;
  if (!options.dryRun) {
    ({ backupPath } = await writeModelsConfig(configPath, nextConfig));
  }

  return {
    configPath,
    provider,
    matchedProvider: update.providerName,
    matchedBy: update.matchedBy,
    requestedBaseUrl,
    baseUrl,
    fetchedModels: discovery.models,
    selectedModels: enrichedModels,
    piModels,
    estimatedModels,
    credentialOnly: false,
    catalogPath: options.catalog?.path,
    catalogFields,
    addedModels: update.addedModels,
    updatedModels: update.updatedModels,
    removedModels: update.removedModels ?? [],
    warnings: update.warnings,
    createdProvider: update.createdProvider,
    backupPath,
    dryRun: Boolean(options.dryRun)
  };
}

function describeEstimatedModels(models) {
  return models
    .filter((model) => model.contextWindow === undefined || model.maxTokens === undefined)
    .map((model) => {
      const missing = [];
      if (model.contextWindow === undefined) {
        missing.push("contextWindow");
      }
      if (model.maxTokens === undefined) {
        missing.push("maxTokens");
      }
      return { id: model.id, missing, applied: estimateModelParams(model.id) };
    });
}

export async function readModelsConfig(configPath) {
  if (!existsSync(configPath)) {
    return { providers: {} };
  }

  const content = await readFile(configPath, "utf8");
  if (!content.trim()) {
    return { providers: {} };
  }

  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not parse ${configPath}: ${reason}. Fix or move the file, then retry.`);
  }

  if (!isRecord(parsed)) {
    throw new Error(`${configPath} must contain a JSON object at the top level`);
  }

  if (!isRecord(parsed.providers)) {
    // Keep every other top-level key so a rewrite does not drop them.
    return { ...parsed, providers: {} };
  }

  return parsed;
}

/**
 * Writes models.json atomically and with owner-only permissions, because the
 * file holds plaintext API keys. A crash mid-write must never truncate the
 * user's only copy of the provider configuration.
 */
export async function writeModelsConfig(configPath, config) {
  const directory = dirname(configPath);
  await mkdir(directory, { recursive: true });

  const tempPath = join(directory, `.${basename(configPath)}.${process.pid}.tmp`);
  const backupPath = `${configPath}.bak`;
  let backupCreated = false;

  if (existsSync(configPath)) {
    try {
      await copyFile(configPath, backupPath);
      await chmod(backupPath, 0o600);
      backupCreated = true;
    } catch {
      // A missing backup must not block the write.
    }
  }

  try {
    await writeFile(tempPath, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await chmod(tempPath, 0o600);
    await rename(tempPath, configPath);
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }

  return { backupPath: backupCreated ? backupPath : undefined };
}

/** Shows enough of a secret to recognize it without leaking it into logs. */
export function maskSecret(value) {
  const text = String(value ?? "");
  if (!text) {
    return "(none)";
  }
  if (text.length < 10) {
    return "***";
  }
  return `${text.slice(0, 4)}...${text.slice(-2)}`;
}

/**
 * Resolves which stored provider this write targets.
 *
 * Identity depends on how the endpoint was named:
 *   - a preset owns its provider id, so the id is the key;
 *   - a custom endpoint has no authority over a name, so its base URL is the key.
 *
 * A name already taken by a *different* base URL is never stolen: the import
 * lands on a suffixed id instead. That keeps two vendors from sharing one entry
 * without needing a confirmation prompt or a --force flag.
 */
export function resolveProviderTarget(providers, options = {}) {
  const warnings = [];
  const requested = String(options.provider ?? "").trim();
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const aliases = unique([baseUrl, ...(options.baseUrlAliases ?? []).map(normalizeBaseUrl)].filter(Boolean));

  if (!requested) {
    throw new Error("Provider name is required");
  }

  const exactName = (name) => Object.keys(providers).find((key) => key.toLowerCase() === name.toLowerCase());

  if (options.presetId) {
    const existing = exactName(requested) ?? exactName(options.presetId);
    return {
      providerName: existing ?? requested,
      matchedBy: existing ? "preset" : "new",
      warnings
    };
  }

  const byBaseUrl = Object.entries(providers).filter(([, value]) =>
    aliases.includes(normalizeBaseUrl(value?.baseUrl)));

  if (byBaseUrl.length === 1) {
    const [name, value] = byBaseUrl[0];
    if (name.toLowerCase() !== requested.toLowerCase()) {
      warnings.push(
        `updating existing provider "${name}": it already uses ${normalizeBaseUrl(value.baseUrl)}`
      );
    }
    return { providerName: name, matchedBy: "baseUrl", warnings };
  }

  if (byBaseUrl.length > 1) {
    const preferred = byBaseUrl.find(([name]) => name.toLowerCase() === requested.toLowerCase());
    const [name] = (preferred ?? byBaseUrl[0]);
    warnings.push(
      `${byBaseUrl.length} providers already use ${baseUrl}; updating "${name}". ` +
      `Rename the others if this is the wrong one.`
    );
    return { providerName: name, matchedBy: "baseUrl", warnings };
  }

  const taken = exactName(requested);
  if (taken) {
    const storedBaseUrl = normalizeBaseUrl(providers[taken].baseUrl);
    const unique = nextAvailableName(providers, requested);
    warnings.push(
      `"${taken}" is already bound to ${storedBaseUrl || "(no base URL)"}; ` +
      `creating "${unique}" instead so both endpoints stay usable`
    );
    return { providerName: unique, matchedBy: "new", warnings };
  }

  return { providerName: requested, matchedBy: "new", warnings };
}

function nextAvailableName(providers, name) {
  const taken = new Set(Object.keys(providers).map((key) => key.toLowerCase()));
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const candidate = `${name}-${suffix}`;
    if (!taken.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  throw new Error(`Could not find a free provider name based on "${name}"`);
}

// Fields the tool derives itself, and therefore overwrites outright.
const TOOL_OWNED_FIELDS = ["id", "name"];
// Fields copied from pi's catalog: overwritten whenever the catalog knows better.
const CATALOG_OWNED_FIELDS = ["thinkingLevelMap", "compat", "cost", "promptCache", "inputLimits"];

/**
 * Reconciles one model against what is already stored.
 *
 * A measured value (endpoint or pi's catalog) beats a stored one, but an
 * *estimate* never overwrites data: a hand-corrected contextWindow must not be
 * clobbered by the fallback. Fields the tool does not own are left untouched so
 * hand-written samplingParams, headers, or per-model baseUrl survive.
 */
export function mergeModelEntry(existing, next, sources = {}) {
  const merged = { ...(isRecord(existing) ? existing : {}) };

  for (const key of TOOL_OWNED_FIELDS) {
    merged[key] = next[key];
  }

  for (const key of ["contextWindow", "maxTokens"]) {
    if (next[key] === undefined) {
      continue;
    }
    if (sources[key] === "sourced" || merged[key] === undefined) {
      merged[key] = next[key];
    }
  }

  // `reasoning` and `input` are tool-owned but only present when positive.
  if (next.reasoning === true) {
    merged.reasoning = true;
  } else if (merged.reasoning !== undefined) {
    delete merged.reasoning;
  }

  if (next.input?.includes("image")) {
    merged.input = [...next.input];
  } else if (merged.input !== undefined) {
    delete merged.input;
  }

  for (const key of CATALOG_OWNED_FIELDS) {
    if (next[key] !== undefined) {
      merged[key] = next[key];
    }
  }

  return merged;
}

export function mergeProviderConfig(config, options) {
  const providers = { ...(config.providers ?? {}) };
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const apiKeyProvided = options.apiKey !== undefined && options.apiKey !== null;
  const apiKeyValue = apiKeyProvided ? String(options.apiKey).trim() : undefined;
  const target = resolveProviderTarget(providers, options);
  const providerName = target.providerName;
  const matchedBy = target.matchedBy;
  const warnings = [...target.warnings];
  const existingProvider = providers[providerName];
  const skipModels = options.skipModels === true;
  const sourcesById = options.modelSources ?? new Map();

  const emptyModelReport = { addedModels: [], updatedModels: [], removedModels: [] };

  if (!existingProvider) {
    providers[providerName] = {
      baseUrl,
      api: options.api,
      ...(apiKeyValue ? { apiKey: apiKeyValue } : {}),
      ...(options.compat ? { compat: options.compat } : {}),
      // Without models, pi keeps its own catalog entries for this provider id.
      ...(skipModels ? {} : { models: options.models })
    };

    return {
      config: { ...config, providers },
      providerName,
      matchedBy,
      warnings,
      createdProvider: true,
      ...(skipModels ? emptyModelReport : { ...emptyModelReport, addedModels: options.models })
    };
  }

  // A credential-only write must not rebind an endpoint that already works.
  const nextProvider = {
    ...existingProvider,
    ...(skipModels ? {} : { baseUrl }),
    api: options.api ?? existingProvider.api
  };
  if (options.compat) {
    nextProvider.compat = options.compat;
  }
  if (apiKeyProvided) {
    if (apiKeyValue) {
      nextProvider.apiKey = apiKeyValue;
    } else {
      delete nextProvider.apiKey;
    }
  }

  if (skipModels) {
    // A credential-only write must not touch the stored model list at all.
    providers[providerName] = nextProvider;
    return {
      config: { ...config, providers },
      providerName,
      matchedBy,
      warnings,
      createdProvider: false,
      ...emptyModelReport
    };
  }

  const storedModels = Array.isArray(existingProvider.models) ? existingProvider.models : [];
  const storedById = new Map(storedModels.map((model) => [model.id, model]));
  const selected = options.models ?? [];
  const selectedById = new Map(selected.map((model) => [model.id, model]));

  const addedModels = [];
  const updatedModels = [];
  // The selection is declarative: anything stored but not selected is dropped.
  const removedModels = storedModels.filter((model) => !selectedById.has(model.id));

  // Keep the stored order for models that survive, so re-imports produce a
  // minimal diff, then append the newcomers in selection order.
  const reconciled = [];
  for (const stored of storedModels) {
    const next = selectedById.get(stored.id);
    if (!next) {
      continue;
    }
    const merged = mergeModelEntry(stored, next, sourcesById.get(next.id));
    reconciled.push(merged);
    updatedModels.push(merged);
  }
  for (const next of selected) {
    if (storedById.has(next.id)) {
      continue;
    }
    reconciled.push(next);
    addedModels.push(next);
  }

  nextProvider.models = reconciled;
  providers[providerName] = nextProvider;

  return {
    config: { ...config, providers },
    providerName,
    matchedBy,
    warnings,
    createdProvider: false,
    addedModels,
    updatedModels,
    removedModels
  };
}

function sameJson(left, right) {
  return stableStringify(left) === stableStringify(right);
}

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (isRecord(value)) {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function extractModelLimits(modelData) {
  if (!isRecord(modelData) && !Array.isArray(modelData)) {
    return {};
  }

  const contextWindow = findNumericField(modelData, CONTEXT_WINDOW_KEYS);
  const maxTokens = findNumericField(modelData, MAX_TOKENS_KEYS);

  return {
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {})
  };
}

/**
 * Reads image-input and reasoning support from whatever shape the endpoint uses.
 * Returns only the keys that were actually present, so an explicit `false` still
 * overrides the model-id heuristics downstream.
 */
export function extractModelCapabilities(modelData) {
  if (!isRecord(modelData) && !Array.isArray(modelData)) {
    return {};
  }

  const modalities = findStringListField(modelData, INPUT_MODALITY_KEYS);
  const visionFlag = findBooleanField(modelData, VISION_FLAG_KEYS);
  const reasoning = findBooleanField(modelData, REASONING_FLAG_KEYS);

  let input;
  if (modalities) {
    input = modalities.includes("image") ? ["text", "image"] : ["text"];
  } else if (visionFlag !== undefined) {
    input = visionFlag ? ["text", "image"] : ["text"];
  }

  return {
    ...(input ? { input } : {}),
    ...(reasoning !== undefined ? { reasoning } : {})
  };
}

/**
 * Resolves the `input` array pi will store. Endpoint metadata wins; otherwise a
 * high-precision model-id fallback decides. An unknown model stays text-only,
 * matching pi's own default.
 */
export function inferModelInput(model) {
  if (model?.input) {
    return model.input;
  }

  const lower = String(model?.id ?? "").toLowerCase();
  return VISION_MODEL_PATTERNS.some((pattern) => pattern.test(lower)) ? ["text", "image"] : undefined;
}

export function estimateModelParams(modelId) {
  const lower = String(modelId ?? "").toLowerCase();
  const rule = MODEL_ESTIMATES.find(({ match }) => match.test(lower));
  const params = rule
    ? { contextWindow: rule.contextWindow, maxTokens: rule.maxTokens }
    : { ...CONSERVATIVE_FALLBACK };

  if (REASONING_PATTERNS.some((pattern) => pattern.test(lower))) {
    params.reasoning = true;
  }

  return params;
}

function getModelsData(payload) {
  if (Array.isArray(payload)) {
    return payload;
  }
  if (!isRecord(payload)) {
    throw new Error("Could not parse model response format");
  }
  if (Array.isArray(payload.data)) {
    return payload.data;
  }
  if (Array.isArray(payload.models)) {
    return payload.models;
  }

  throw new Error("Could not parse model response format");
}

function findNumericField(data, keys, depth = 0) {
  if (depth > MAX_LIMIT_SEARCH_DEPTH) {
    return undefined;
  }

  if (Array.isArray(data)) {
    for (const item of data) {
      const found = findNumericField(item, keys, depth);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }

  if (!isRecord(data)) {
    return undefined;
  }

  for (const expectedKey of keys) {
    for (const [actualKey, value] of Object.entries(data)) {
      if (keyMatches(actualKey, expectedKey)) {
        const parsed = parseTokenLimit(value);
        if (parsed !== undefined) {
          return parsed;
        }
      }
    }
  }

  for (const [key, value] of Object.entries(data)) {
    if (LIMIT_SEARCH_SKIP_KEYS.has(normalizeKey(key))) {
      continue;
    }
    const found = findNumericField(value, keys, depth + 1);
    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

function findStringListField(data, keys, depth = 0) {
  if (depth > MAX_LIMIT_SEARCH_DEPTH) {
    return undefined;
  }

  if (Array.isArray(data)) {
    // A bare array only counts when it looks like a modality list.
    const values = data.filter((item) => typeof item === "string").map((item) => item.trim().toLowerCase());
    if (values.length === data.length && values.some((value) => value === "text" || value === "image")) {
      return values;
    }
    for (const item of data) {
      const found = findStringListField(item, keys, depth);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }

  if (!isRecord(data)) {
    return undefined;
  }

  for (const expectedKey of keys) {
    for (const [actualKey, value] of Object.entries(data)) {
      if (!keyMatches(actualKey, expectedKey)) {
        continue;
      }
      const found = toModalityList(value);
      if (found) {
        return found;
      }
    }
  }

  for (const [key, value] of Object.entries(data)) {
    if (LIMIT_SEARCH_SKIP_KEYS.has(normalizeKey(key))) {
      continue;
    }
    const found = findStringListField(value, keys, depth + 1);
    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

/**
 * Accepts `["text","image"]` as well as the OpenRouter shape
 * `modalities: { input: [...], output: [...] }`.
 */
function toModalityList(value) {
  if (typeof value === "string") {
    const single = value.trim().toLowerCase();
    return single ? [single] : undefined;
  }
  if (Array.isArray(value)) {
    const list = value.filter((item) => typeof item === "string").map((item) => item.trim().toLowerCase());
    return list.length > 0 ? list : undefined;
  }
  if (isRecord(value)) {
    return toModalityList(value.input ?? value.inputs ?? value.supported);
  }
  return undefined;
}

function findBooleanField(data, keys, depth = 0) {
  if (depth > MAX_LIMIT_SEARCH_DEPTH) {
    return undefined;
  }

  if (Array.isArray(data)) {
    for (const item of data) {
      const found = findBooleanField(item, keys, depth);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }

  if (!isRecord(data)) {
    return undefined;
  }

  for (const expectedKey of keys) {
    for (const [actualKey, value] of Object.entries(data)) {
      if (!keyMatches(actualKey, expectedKey)) {
        continue;
      }
      const parsed = toBoolean(value);
      if (parsed !== undefined) {
        return parsed;
      }
    }
  }

  for (const [key, value] of Object.entries(data)) {
    if (LIMIT_SEARCH_SKIP_KEYS.has(normalizeKey(key))) {
      continue;
    }
    const found = findBooleanField(value, keys, depth + 1);
    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

function toBoolean(value) {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true") {
      return true;
    }
    if (text === "false") {
      return false;
    }
  }
  return undefined;
}

function parseTokenLimit(value) {
  if (typeof value === "boolean") {
    return undefined;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.trunc(value);
  }
  if (typeof value !== "string") {
    return undefined;
  }

  const text = value.trim().toLowerCase().replace(/[, _]/g, "");
  const match = /^(\d+(?:\.\d+)?)([km])?$/.exec(text);
  if (!match) {
    return undefined;
  }

  let number = Number.parseFloat(match[1]);
  if (match[2] === "k") {
    number *= 1000;
  } else if (match[2] === "m") {
    number *= 1000000;
  }

  return number > 0 ? Math.trunc(number) : undefined;
}

function keyMatches(actualKey, expectedKey) {
  const actual = normalizeKey(actualKey);
  const expected = normalizeKey(expectedKey);
  return actual === expected || actual.endsWith(`.${expected}`);
}

function normalizeKey(key) {
  return String(key).toLowerCase().replace(/[^a-z0-9.]/g, "");
}

function getStringField(record, keys) {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function buildHeaders(apiKey) {
  const key = String(apiKey ?? "").trim();
  return key ? { authorization: `Bearer ${key}` } : {};
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unique(items) {
  return Array.from(new Set(items));
}

// Re-exported so the documented preset helpers work through the "." entry
// point; `exports` in package.json does not expose `./src/presets.js`.
export { PROVIDER_PRESETS, listPresets, presetNames, resolvePreset } from "./presets.js";
