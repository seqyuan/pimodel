import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

export interface RemoteModel {
  id: string;
  name: string;
  ownedBy: string;
  contextWindow?: number;
  maxTokens?: number;
}

export interface PiModel {
  id: string;
  name: string;
  reasoning?: boolean;
  contextWindow: number;
  maxTokens: number;
}

export interface ProviderConfig {
  name?: string;
  baseUrl?: string;
  api?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  authHeader?: boolean;
  models?: PiModel[];
}

export interface ModelsConfig {
  providers: Record<string, ProviderConfig>;
}

export interface ImportOptions {
  provider: string;
  baseUrl: string;
  apiKey?: string;
  modelIds?: string[];
  modelIndexes?: number[];
  allModels?: boolean;
  configPath?: string;
  api?: string;
  enrich?: boolean;
  dryRun?: boolean;
  replaceExisting?: boolean;
  includeProviderPrefix?: boolean;
}

export interface ImportResult {
  configPath: string;
  provider: string;
  matchedProvider?: string;
  baseUrl: string;
  fetchedModels: RemoteModel[];
  selectedModels: RemoteModel[];
  piModels: PiModel[];
  addedModels: PiModel[];
  updatedModels: PiModel[];
  skippedModels: PiModel[];
  createdProvider: boolean;
  dryRun: boolean;
}

const DEFAULT_PI_CONFIG_RELATIVE_PATH = ".pi/agent/models.json";

const DEFAULT_CONFIGS: Record<string, { contextWindow: number; maxTokens: number }> = {
  claude: { contextWindow: 200000, maxTokens: 16000 },
  gpt: { contextWindow: 200000, maxTokens: 16000 },
  deepseek: { contextWindow: 128000, maxTokens: 8192 },
  qwen: { contextWindow: 128000, maxTokens: 8192 },
  llama: { contextWindow: 8192, maxTokens: 4096 },
  default: { contextWindow: 200000, maxTokens: 16000 }
};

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

export function getDefaultModelsConfigPath(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim();
  if (agentDir) {
    return join(agentDir, "models.json");
  }
  return join(homedir(), DEFAULT_PI_CONFIG_RELATIVE_PATH);
}

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

export function getModelListEndpoints(baseUrl: string): string[] {
  const normalized = normalizeBaseUrl(baseUrl);
  return unique([
    `${normalized}/v1/models`,
    `${normalized}/models`,
    `${normalized}/api/models`,
    `${normalized}/api/tags`
  ]);
}

export async function fetchModels(baseUrl: string, apiKey = "", log: (message: string) => void = () => {}): Promise<RemoteModel[]> {
  const headers = buildHeaders(apiKey);
  let payload: unknown;
  let connectedEndpoint: string | undefined;

  for (const endpoint of getModelListEndpoints(baseUrl)) {
    try {
      log(`Trying ${endpoint}`);
      const response = await fetch(endpoint, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(30000)
      });

      if (response.status === 200) {
        payload = await response.json();
        connectedEndpoint = endpoint;
        break;
      }
      if (response.status !== 404) {
        log(`Status ${response.status} from ${endpoint}`);
      }
    } catch (error) {
      log(`Failed ${endpoint}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (!connectedEndpoint) {
    throw new Error("Could not connect to any model endpoint");
  }

  log(`Connected ${connectedEndpoint}`);
  return parseModelList(payload);
}

export function parseModelList(payload: unknown): RemoteModel[] {
  const modelsData = getModelsData(payload);
  const models: RemoteModel[] = [];

  for (const item of modelsData) {
    if (typeof item === "string") {
      models.push({ id: item, name: item, ownedBy: "unknown" });
      continue;
    }

    if (!isRecord(item)) {
      continue;
    }

    const id = getStringField(item, ["id", "model_id", "name", "model"]);
    if (!id) {
      continue;
    }

    const limits = extractModelLimits(item);
    models.push({
      id,
      name: getStringField(item, ["name"]) ?? id,
      ownedBy: getStringField(item, ["owned_by", "ownedBy"]) ?? "unknown",
      ...limits
    });
  }

  return models;
}

export function selectModels(models: RemoteModel[], options: Pick<ImportOptions, "allModels" | "modelIds" | "modelIndexes">): RemoteModel[] {
  if (options.allModels || (!options.modelIds?.length && !options.modelIndexes?.length)) {
    return [...models];
  }

  const selected = new Map<string, RemoteModel>();
  for (const index of options.modelIndexes ?? []) {
    const model = models[index - 1];
    if (model) {
      selected.set(model.id, model);
    }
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

export async function enrichModelsWithRemoteMetadata(
  baseUrl: string,
  apiKey: string | undefined,
  models: RemoteModel[],
  log: (message: string) => void = () => {}
): Promise<RemoteModel[]> {
  const enriched = models.map((model) => ({ ...model }));
  const needDetail = enriched.filter((model) => model.contextWindow === undefined || model.maxTokens === undefined);

  if (needDetail.length === 0) {
    return enriched;
  }

  log(`Trying model detail endpoints for ${needDetail.length} selected model(s)`);

  for (const model of needDetail) {
    const detail = await fetchModelDetail(baseUrl, apiKey ?? "", model.id);
    if (!detail) {
      continue;
    }

    const limits = extractModelLimits(detail);
    model.contextWindow ??= limits.contextWindow;
    model.maxTokens ??= limits.maxTokens;
  }

  return enriched;
}

export async function fetchModelDetail(baseUrl: string, apiKey: string, modelId: string): Promise<Record<string, unknown> | undefined> {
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

export function convertToPiModels(models: RemoteModel[], includeProviderPrefix = false, provider?: string): PiModel[] {
  return models.map((model) => {
    const fallback = estimateModelParams(model.id);
    const id = includeProviderPrefix && provider ? `${provider}/${model.id}` : model.id;
    const piModel: PiModel = {
      id,
      name: model.name ?? model.id,
      contextWindow: model.contextWindow ?? fallback.contextWindow,
      maxTokens: model.maxTokens ?? fallback.maxTokens
    };

    if (fallback.reasoning) {
      piModel.reasoning = true;
    }

    return piModel;
  });
}

export async function importModels(options: ImportOptions, log: (message: string) => void = () => {}): Promise<ImportResult> {
  const configPath = options.configPath ?? getDefaultModelsConfigPath();
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchedModels = await fetchModels(baseUrl, options.apiKey, log);
  const selectedModels = selectModels(fetchedModels, options);
  const enrichedModels = options.enrich === false
    ? selectedModels
    : await enrichModelsWithRemoteMetadata(baseUrl, options.apiKey, selectedModels, log);
  const piModels = convertToPiModels(enrichedModels, options.includeProviderPrefix, options.provider);
  const existingConfig = await readModelsConfig(configPath);
  const update = mergeProviderConfig(existingConfig, {
    provider: options.provider,
    baseUrl,
    apiKey: options.apiKey,
    api: options.api ?? "openai-completions",
    models: piModels,
    replaceExisting: options.replaceExisting
  });

  if (!options.dryRun) {
    await mkdir(dirname(configPath), { recursive: true });
    await writeFile(configPath, `${JSON.stringify(update.config, null, 2)}\n`, "utf8");
  }

  return {
    configPath,
    provider: options.provider,
    matchedProvider: update.providerName,
    baseUrl,
    fetchedModels,
    selectedModels: enrichedModels,
    piModels,
    addedModels: update.addedModels,
    updatedModels: update.updatedModels,
    skippedModels: update.skippedModels,
    createdProvider: update.createdProvider,
    dryRun: options.dryRun ?? false
  };
}

export async function readModelsConfig(configPath: string): Promise<ModelsConfig> {
  if (!existsSync(configPath)) {
    return { providers: {} };
  }

  const content = await readFile(configPath, "utf8");
  if (!content.trim()) {
    return { providers: {} };
  }

  const parsed = JSON.parse(content) as unknown;
  if (!isRecord(parsed)) {
    return { providers: {} };
  }

  if (!isRecord(parsed.providers)) {
    return { providers: {} };
  }

  return parsed as unknown as ModelsConfig;
}

export function mergeProviderConfig(
  config: ModelsConfig,
  options: {
    provider: string;
    baseUrl: string;
    apiKey?: string;
    api: string;
    models: PiModel[];
    replaceExisting?: boolean;
  }
): {
  config: ModelsConfig;
  providerName: string;
  addedModels: PiModel[];
  updatedModels: PiModel[];
  skippedModels: PiModel[];
  createdProvider: boolean;
} {
  const providers = { ...(config.providers ?? {}) };
  const normalizedBaseUrl = normalizeBaseUrl(options.baseUrl);
  let providerName = options.provider;

  for (const [name, providerConfig] of Object.entries(providers)) {
    if (providerConfig.baseUrl === normalizedBaseUrl && (providerConfig.apiKey ?? "") === (options.apiKey ?? "")) {
      providerName = name;
      break;
    }
  }

  const existingProvider = providers[providerName];
  const addedModels: PiModel[] = [];
  const updatedModels: PiModel[] = [];
  const skippedModels: PiModel[] = [];

  if (!existingProvider) {
    providers[providerName] = {
      baseUrl: normalizedBaseUrl,
      api: options.api,
      ...(options.apiKey ? { apiKey: options.apiKey } : {}),
      models: options.models
    };

    return {
      config: { ...config, providers },
      providerName,
      addedModels: options.models,
      updatedModels,
      skippedModels,
      createdProvider: true
    };
  }

  const existingModels = Array.isArray(existingProvider.models) ? [...existingProvider.models] : [];
  const modelIndex = new Map(existingModels.map((model, index) => [model.id, index]));

  for (const model of options.models) {
    const index = modelIndex.get(model.id);
    if (index === undefined) {
      modelIndex.set(model.id, existingModels.length);
      existingModels.push(model);
      addedModels.push(model);
      continue;
    }

    if (options.replaceExisting) {
      existingModels[index] = model;
      updatedModels.push(model);
      continue;
    }

    skippedModels.push(model);
  }

  providers[providerName] = {
    ...existingProvider,
    baseUrl: existingProvider.baseUrl ?? normalizedBaseUrl,
    api: existingProvider.api ?? options.api,
    ...(existingProvider.apiKey || !options.apiKey ? {} : { apiKey: options.apiKey }),
    models: existingModels
  };

  return {
    config: { ...config, providers },
    providerName,
    addedModels,
    updatedModels,
    skippedModels,
    createdProvider: false
  };
}

export function extractModelLimits(modelData: unknown): Partial<Pick<RemoteModel, "contextWindow" | "maxTokens">> {
  const contextWindow = findNumericField(modelData, CONTEXT_WINDOW_KEYS);
  const maxTokens = findNumericField(modelData, MAX_TOKENS_KEYS);
  return {
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxTokens ? { maxTokens } : {})
  };
}

export function estimateModelParams(modelId: string): { contextWindow: number; maxTokens: number; reasoning?: boolean } {
  const lower = modelId.toLowerCase();

  if (lower.includes("claude")) {
    return {
      ...DEFAULT_CONFIGS.claude,
      ...((lower.includes("thinking") || lower.includes("reasoning")) ? { reasoning: true } : {})
    };
  }
  if (lower.includes("gpt")) {
    return { ...DEFAULT_CONFIGS.gpt };
  }
  if (lower.includes("deepseek")) {
    return { ...DEFAULT_CONFIGS.deepseek };
  }
  if (lower.includes("qwen")) {
    return { ...DEFAULT_CONFIGS.qwen };
  }
  if (lower.includes("llama")) {
    return { ...DEFAULT_CONFIGS.llama };
  }

  return { ...DEFAULT_CONFIGS.default };
}

function getModelsData(payload: unknown): unknown[] {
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

function findNumericField(data: unknown, keys: string[]): number | undefined {
  if (Array.isArray(data)) {
    for (const item of data) {
      const found = findNumericField(item, keys);
      if (found) {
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
        if (parsed) {
          return parsed;
        }
      }
    }
  }

  for (const value of Object.values(data)) {
    const found = findNumericField(value, keys);
    if (found) {
      return found;
    }
  }

  return undefined;
}

function parseTokenLimit(value: unknown): number | undefined {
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

function keyMatches(actualKey: string, expectedKey: string): boolean {
  const actual = normalizeKey(actualKey);
  const expected = normalizeKey(expectedKey);
  return actual === expected || actual.endsWith(`.${expected}`);
}

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9.]/g, "");
}

function getStringField(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }
  return undefined;
}

function buildHeaders(apiKey: string): Record<string, string> {
  return apiKey.trim() ? { authorization: `Bearer ${apiKey.trim()}` } : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unique<T>(items: T[]): T[] {
  return Array.from(new Set(items));
}
