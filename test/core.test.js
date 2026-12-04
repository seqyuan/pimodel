import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  DEFAULT_API,
  MODELS_SCHEMA_URL,
  applyCatalogMetadata,
  convertToPiModels,
  deriveProviderBaseUrl,
  estimateModelParams,
  extractModelCapabilities,
  extractModelLimits,
  fetchModelsResult,
  findCatalogModel,
  getDefaultCatalogPath,
  getDefaultModelsConfigPath,
  getModelListEndpoints,
  importModels,
  inferModelInput,
  maskSecret,
  mergeModelEntry,
  mergeProviderConfig,
  parseModelList,
  readModelsConfig,
  readPiCatalog,
  resolveProviderTarget,
  resolveConfigPath,
  selectModels,
  writeModelsConfig
} from "../src/core.js";
import { listPresets, presetNames, resolvePreset } from "../src/presets.js";

async function tempConfigPath() {
  const directory = await mkdtemp(join(tmpdir(), "pimodel-test-"));
  return join(directory, "models.json");
}

function provider(overrides = {}) {
  return {
    baseUrl: "https://api.example.com/v1",
    api: DEFAULT_API,
    apiKey: "key-1",
    models: [{ id: "model-a", name: "model-a", contextWindow: 8192, maxTokens: 1024 }],
    ...overrides
  };
}

test("parseModelList handles every supported payload shape", () => {
  assert.deepEqual(parseModelList({ data: [{ id: "a", owned_by: "x" }] }).map((m) => m.id), ["a"]);
  assert.deepEqual(parseModelList({ models: [{ name: "b" }] }).map((m) => m.id), ["b"]);
  assert.deepEqual(parseModelList(["c", " d "]).map((m) => m.id), ["c", "d"]);
  assert.throws(() => parseModelList({ unexpected: true }), /Could not parse model response format/);
});

test("parseModelList drops duplicate ids so the picker never sees duplicate values", () => {
  const models = parseModelList({ data: [{ id: "a" }, { id: "a" }, { id: "b" }] });
  assert.deepEqual(models.map((model) => model.id), ["a", "b"]);
});

test("extractModelLimits reads nested provider shapes", () => {
  assert.deepEqual(
    extractModelLimits({ id: "x", context_length: 200000, top_provider: { max_completion_tokens: 8192 } }),
    { contextWindow: 200000, maxTokens: 8192 }
  );
  assert.deepEqual(
    extractModelLimits({ model_info: { "llama.context_length": 131072 } }),
    { contextWindow: 131072 }
  );
  assert.deepEqual(extractModelLimits({ limits: { max_context_length: "128k" } }), { contextWindow: 128000 });
});

test("extractModelLimits ignores request and usage containers", () => {
  assert.deepEqual(extractModelLimits({ id: "x", usage: { max_tokens: 512 } }), {});
  assert.deepEqual(extractModelLimits({ id: "x", default_parameters: { max_tokens: 256 } }), {});
});

test("estimateModelParams is conservative for unknown models", () => {
  const unknown = estimateModelParams("mistral-large-latest");
  assert.equal(unknown.contextWindow, 8192);
  assert.equal(unknown.maxTokens, 4096);

  assert.equal(estimateModelParams("gpt-4").contextWindow, 8192);
  assert.equal(estimateModelParams("gpt-4o-mini").contextWindow, 128000);
  assert.equal(estimateModelParams("claude-sonnet-4-thinking").reasoning, true);
  assert.equal(estimateModelParams("o3-mini").reasoning, true);
});

test("convertToPiModels never overstates an unknown model", () => {
  const [model] = convertToPiModels([{ id: "some-local-model" }], false, "p");
  assert.equal(model.contextWindow, 8192);
  assert.equal(model.maxTokens, 4096);
  assert.equal(model.reasoning, undefined);
});

test("selectModels reports out-of-range numbers instead of dropping them", () => {
  const models = [{ id: "a" }, { id: "b" }];
  assert.equal(selectModels(models, { allModels: true }).length, 2);
  assert.equal(selectModels(models, {}).length, 2);
  assert.deepEqual(selectModels(models, { modelIndexes: [2] }).map((m) => m.id), ["b"]);
  assert.deepEqual(selectModels(models, { modelIds: ["a"] }).map((m) => m.id), ["a"]);
  assert.throws(() => selectModels(models, { modelIndexes: [9] }), /out of range: 9/);
  assert.throws(() => selectModels(models, { modelIds: ["nope"] }), /Model not found: nope/);
});

test("deriveProviderBaseUrl adds the /v1 prefix PI needs", () => {
  assert.equal(deriveProviderBaseUrl("https://api.openai.com", "https://api.openai.com/v1/models"), "https://api.openai.com/v1");
  assert.equal(deriveProviderBaseUrl("https://api.openai.com/v1/", "https://api.openai.com/v1/models"), "https://api.openai.com/v1");
  assert.equal(deriveProviderBaseUrl("http://localhost:11434", "http://localhost:11434/api/tags"), "http://localhost:11434/v1");
  assert.equal(deriveProviderBaseUrl("https://proxy.test", "https://proxy.test/models"), "https://proxy.test");
  assert.equal(deriveProviderBaseUrl("https://proxy.test", "https://proxy.test/models", "anthropic-messages"), "https://proxy.test");
});

test("getModelListEndpoints also accepts a pasted model-list URL", () => {
  const endpoints = getModelListEndpoints("https://api.openai.com/v1/models");
  assert.equal(endpoints[0], "https://api.openai.com/v1/models");
});

test("mergeProviderConfig creates a provider and omits an empty apiKey", () => {
  const result = mergeProviderConfig({ providers: {} }, {
    provider: "local",
    baseUrl: "http://localhost:11434/v1",
    apiKey: "",
    api: DEFAULT_API,
    models: [{ id: "m1" }]
  });

  assert.equal(result.createdProvider, true);
  assert.equal(result.matchedBy, "new");
  assert.deepEqual(result.config.providers.local, {
    baseUrl: "http://localhost:11434/v1",
    api: DEFAULT_API,
    models: [{ id: "m1" }]
  });
});

test("mergeProviderConfig updates an existing provider matched by base URL", () => {
  const config = { providers: { openai: provider() } };
  const result = mergeProviderConfig(config, {
    provider: "openai",
    baseUrl: "https://api.example.com/v1",
    apiKey: "key-2",
    api: DEFAULT_API,
    models: [{ id: "model-b" }]
  });

  assert.equal(result.matchedBy, "baseUrl");
  assert.equal(result.createdProvider, false);
  assert.equal(result.config.providers.openai.apiKey, "key-2");
  assert.deepEqual(result.warnings, [], "same name, same endpoint: nothing to report");
});

test("a preset owns its provider id, so it wins over the base URL", () => {
  const config = { providers: { bailian: { baseUrl: "https://old.example/v1", api: DEFAULT_API, models: [] } } };
  const result = mergeProviderConfig(config, {
    provider: "bailian",
    presetId: "bailian",
    baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    api: DEFAULT_API,
    models: [{ id: "qwen3.8-max" }]
  });

  assert.equal(result.matchedBy, "preset");
  assert.equal(result.config.providers.bailian.baseUrl, "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1");
  assert.deepEqual(Object.keys(result.config.providers), ["bailian"]);
});

test("mergeProviderConfig reuses the stored name for a matching base URL", () => {
  const config = { providers: { work: provider({ apiKey: "wrong" }) } };
  const result = mergeProviderConfig(config, {
    provider: "work-proxy",
    baseUrl: "https://api.example.com/v1",
    apiKey: "right",
    api: DEFAULT_API,
    models: []
  });

  assert.equal(result.matchedBy, "baseUrl");
  assert.equal(result.providerName, "work");
  assert.deepEqual(Object.keys(result.config.providers), ["work"]);
  assert.equal(result.config.providers.work.apiKey, "right");
  assert.match(result.warnings.join(" "), /updating existing provider "work"/);
});

test("a name bound to another endpoint is never stolen; the import lands on a suffix", () => {
  const config = { providers: { openai: provider() } };
  const result = mergeProviderConfig(config, {
    provider: "openai",
    baseUrl: "https://api.othervendor.com/v1",
    apiKey: "other-key",
    api: DEFAULT_API,
    models: [{ id: "other-model" }]
  });

  assert.equal(result.providerName, "openai-2");
  assert.equal(result.createdProvider, true);
  assert.deepEqual(Object.keys(result.config.providers).sort(), ["openai", "openai-2"]);
  assert.equal(result.config.providers.openai.baseUrl, "https://api.example.com/v1");
  assert.deepEqual(result.config.providers.openai.models, provider().models);
  assert.equal(result.config.providers["openai-2"].baseUrl, "https://api.othervendor.com/v1");
  assert.match(result.warnings.join(" "), /"openai" is already bound to/);
});

test("repeated collisions keep counting up", () => {
  const config = {
    providers: {
      openai: provider(),
      "openai-2": provider({ baseUrl: "https://api.second.test/v1" })
    }
  };
  const result = mergeProviderConfig(config, {
    provider: "openai",
    baseUrl: "https://api.third.test/v1",
    api: DEFAULT_API,
    models: []
  });

  assert.equal(result.providerName, "openai-3");
});

test("mergeProviderConfig clears the api key when an empty value is given", () => {
  const config = { providers: { local: provider({ baseUrl: "http://localhost:11434/v1", apiKey: "secret" }) } };
  const result = mergeProviderConfig(config, {
    provider: "local",
    baseUrl: "http://localhost:11434/v1",
    apiKey: "",
    api: DEFAULT_API,
    models: []
  });

  assert.equal("apiKey" in result.config.providers.local, false);
});

test("mergeProviderConfig keeps the stored api key when none is provided", () => {
  const config = { providers: { local: provider() } };
  const result = mergeProviderConfig(config, {
    provider: "local",
    baseUrl: "https://api.example.com/v1",
    models: []
  });

  assert.equal(result.config.providers.local.apiKey, "key-1");
});

test("mergeProviderConfig reconciles the model list instead of appending", () => {
  const config = {
    providers: {
      openai: provider({
        models: [
          { id: "model-a", contextWindow: 8192, maxTokens: 1024 },
          { id: "model-b" },
          { id: "stale-model" }
        ]
      })
    }
  };
  const result = mergeProviderConfig(config, {
    provider: "openai",
    baseUrl: "https://api.example.com/v1",
    api: DEFAULT_API,
    models: [
      { id: "model-a", contextWindow: 8192, maxTokens: 1024 },
      { id: "model-c" }
    ]
  });

  assert.deepEqual(result.config.providers.openai.models.map((m) => m.id), ["model-a", "model-c"]);
  assert.deepEqual(result.addedModels.map((m) => m.id), ["model-c"]);
  assert.deepEqual(result.updatedModels.map((m) => m.id), ["model-a"]);
  assert.deepEqual(result.removedModels.map((m) => m.id), ["model-b", "stale-model"]);
});

test("a stored model keeps its metadata when the new value is only an estimate", () => {
  const config = {
    providers: {
      openai: provider({ models: [{ id: "model-a", contextWindow: 32768, maxTokens: 4096 }] })
    }
  };
  const result = mergeProviderConfig(config, {
    provider: "openai",
    baseUrl: "https://api.example.com/v1",
    api: DEFAULT_API,
    models: [{ id: "model-a", contextWindow: 8192, maxTokens: 4096 }],
    modelSources: new Map([["model-a", { contextWindow: "estimated", maxTokens: "estimated" }]])
  });

  assert.equal(result.config.providers.openai.models[0].contextWindow, 32768, "hand-tuned value survives");
  assert.equal(result.config.providers.openai.models[0].maxTokens, 4096);
});

test("a measured value overwrites the stored one", () => {
  const config = {
    providers: {
      openai: provider({ models: [{ id: "model-a", contextWindow: 8192, maxTokens: 1024 }] })
    }
  };
  const result = mergeProviderConfig(config, {
    provider: "openai",
    baseUrl: "https://api.example.com/v1",
    api: DEFAULT_API,
    models: [{ id: "model-a", contextWindow: 200000, maxTokens: 64000 }],
    modelSources: new Map([["model-a", { contextWindow: "sourced", maxTokens: "sourced" }]])
  });

  assert.equal(result.config.providers.openai.models[0].contextWindow, 200000);
  assert.equal(result.config.providers.openai.models[0].maxTokens, 64000);
});

test("mergeModelEntry leaves fields the tool does not own untouched", () => {
  const merged = mergeModelEntry(
    {
      id: "model-a",
      name: "Old name",
      contextWindow: 8192,
      samplingParams: { temperature: 0.2 },
      headers: { "x-team": "ml" },
      baseUrl: "https://pinned.example/v1"
    },
    { id: "model-a", name: "model-a", contextWindow: 200000, maxTokens: 64000 },
    { contextWindow: "sourced", maxTokens: "sourced" }
  );

  assert.equal(merged.name, "model-a", "tool owns name");
  assert.equal(merged.contextWindow, 200000);
  assert.deepEqual(merged.samplingParams, { temperature: 0.2 });
  assert.deepEqual(merged.headers, { "x-team": "ml" });
  assert.equal(merged.baseUrl, "https://pinned.example/v1");
});

test("resolveProviderTarget follows the identity rule", () => {
  const providers = {
    OpenAI: { baseUrl: "https://api.example.com/v1" },
    other: { baseUrl: "https://api.other.test/v1" }
  };

  // Custom endpoint whose base URL is already stored: reuse the stored name.
  assert.deepEqual(
    resolveProviderTarget(providers, { provider: "mine", baseUrl: "https://api.example.com/v1" }),
    { providerName: "OpenAI", matchedBy: "baseUrl", warnings: ['updating existing provider "OpenAI": it already uses https://api.example.com/v1'] }
  );

  // Custom endpoint, free name: create it.
  assert.deepEqual(
    resolveProviderTarget(providers, { provider: "fresh", baseUrl: "https://api.fresh.test/v1" }),
    { providerName: "fresh", matchedBy: "new", warnings: [] }
  );

  // Name taken by another endpoint: never steal it.
  const stolen = resolveProviderTarget(providers, { provider: "other", baseUrl: "https://api.fresh.test/v1" });
  assert.equal(stolen.providerName, "other-2");
  assert.match(stolen.warnings[0], /"other" is already bound to https:\/\/api.other.test\/v1/);

  // A preset owns its id and may rebind it.
  const preset = resolveProviderTarget(providers, {
    provider: "OpenAI",
    presetId: "openai",
    baseUrl: "https://api.newvendor.test/v1"
  });
  assert.equal(preset.providerName, "OpenAI");
  assert.equal(preset.matchedBy, "preset");
});

test("maskSecret keeps a key recognizable without leaking it", () => {
  assert.equal(maskSecret(""), "(none)");
  assert.equal(maskSecret(undefined), "(none)");
  assert.equal(maskSecret("short"), "***");
  assert.equal(maskSecret("sk-OLDKEY"), "***");
  assert.equal(maskSecret("sk-abcdefghijklmnop"), "sk-a...op");
});

test("importModels never writes into a provider bound to another endpoint", async () => {
  const configPath = await tempConfigPath();
  await writeModelsConfig(configPath, {
    providers: { openai: { baseUrl: "https://api.example.com/v1", api: DEFAULT_API, apiKey: "key-1", models: [] } }
  });

  const result = await importModels({
    provider: "openai",
    baseUrl: "https://api.othervendor.com/v1",
    apiKey: "other-key",
    configPath,
    enrich: false,
    fetchedModels: [{ id: "other-model" }],
    discoveredEndpoint: "https://api.othervendor.com/v1/models"
  });

  const written = JSON.parse(await readFile(configPath, "utf8"));
  assert.equal(result.matchedProvider, "openai-2");
  assert.equal(written.providers.openai.baseUrl, "https://api.example.com/v1");
  assert.equal(written.providers.openai.apiKey, "key-1");
  assert.equal(written.providers["openai-2"].apiKey, "other-key");
});

test("extractModelCapabilities reads modalities from every supported shape", () => {
  assert.deepEqual(
    extractModelCapabilities({ architecture: { input_modalities: ["text", "image"] } }),
    { input: ["text", "image"] }
  );
  assert.deepEqual(
    extractModelCapabilities({ modalities: { input: ["text", "image"], output: ["text"] } }),
    { input: ["text", "image"] }
  );
  assert.deepEqual(extractModelCapabilities({ capabilities: { vision: true } }), { input: ["text", "image"] });
  assert.deepEqual(extractModelCapabilities({ supports_vision: "true" }), { input: ["text", "image"] });
  // An explicit text-only answer must win over the model-id heuristic.
  assert.deepEqual(extractModelCapabilities({ input_modalities: ["text"] }), { input: ["text"] });
  assert.deepEqual(extractModelCapabilities({ capabilities: { vision: false } }), { input: ["text"] });
});

test("extractModelCapabilities reads reasoning without mistaking objects for flags", () => {
  assert.deepEqual(extractModelCapabilities({ capabilities: { reasoning: true } }), { reasoning: true });
  assert.deepEqual(extractModelCapabilities({ supports_thinking: "false" }), { reasoning: false });
  assert.deepEqual(extractModelCapabilities({ reasoning: { effort: "high" } }), {});
  assert.deepEqual(extractModelCapabilities({ usage: { reasoning: true } }), {});
});

test("inferModelInput only claims image support when it is verifiable", () => {
  assert.deepEqual(inferModelInput({ id: "qwen2.5-vl-72b" }), ["text", "image"]);
  assert.deepEqual(inferModelInput({ id: "gpt-5.3-codex" }), ["text", "image"]);
  assert.deepEqual(inferModelInput({ id: "claude-sonnet-4.5" }), ["text", "image"]);
  assert.deepEqual(inferModelInput({ id: "glm-4.5v" }), ["text", "image"]);
  // Ambiguous ids stay text-only: pi's own default.
  assert.equal(inferModelInput({ id: "mimo-v2.5-pro" }), undefined);
  assert.equal(inferModelInput({ id: "text-embedding-3-large" }), undefined);
  // Endpoint metadata beats the id heuristic in both directions.
  assert.deepEqual(inferModelInput({ id: "gpt-4o", input: ["text"] }), ["text"]);
  assert.deepEqual(inferModelInput({ id: "mystery-model", input: ["text", "image"] }), ["text", "image"]);
});

test("convertToPiModels writes input only for image-capable models", () => {
  const [vision, textOnly, unknown] = convertToPiModels([
    { id: "qwen2.5-vl-72b" },
    { id: "gpt-4o", input: ["text"] },
    { id: "mimo-v2.5-pro" }
  ]);

  assert.deepEqual(vision.input, ["text", "image"]);
  assert.equal("input" in textOnly, false, "pi already defaults to [text]");
  assert.equal("input" in unknown, false);
});

test("convertToPiModels lets endpoint metadata override the reasoning heuristic", () => {
  const [declared, explicitFalse, heuristic] = convertToPiModels([
    { id: "mystery-model", reasoning: true },
    { id: "claude-sonnet-4-thinking", reasoning: false },
    { id: "deepseek-r1" }
  ]);

  assert.equal(declared.reasoning, true);
  assert.equal("reasoning" in explicitFalse, false);
  assert.equal(heuristic.reasoning, true);
});

test("parseModelList carries capabilities into the imported models", () => {
  const models = parseModelList({
    data: [
      { id: "vision-proxy", architecture: { input_modalities: ["text", "image"] } },
      { id: "plain-proxy" }
    ]
  });

  assert.deepEqual(models[0].input, ["text", "image"]);
  assert.equal(models[1].input, undefined);
  assert.equal(convertToPiModels(models)[0].input.includes("image"), true);
  assert.equal("input" in convertToPiModels(models)[1], false);
});

test("readModelsConfig keeps unrelated top-level keys", async () => {
  const configPath = await tempConfigPath();
  await writeFile(configPath, JSON.stringify({ $schema: MODELS_SCHEMA_URL, providers: "broken", extra: 1 }), "utf8");

  const config = await readModelsConfig(configPath);
  assert.deepEqual(config, { $schema: MODELS_SCHEMA_URL, providers: {}, extra: 1 });
});

test("readModelsConfig reports broken JSON with the file path", async () => {
  const configPath = await tempConfigPath();
  await writeFile(configPath, "{ not json", "utf8");
  await assert.rejects(() => readModelsConfig(configPath), new RegExp(`Could not parse ${configPath}`));
});

test("readModelsConfig tolerates a missing or empty file", async () => {
  const configPath = await tempConfigPath();
  assert.deepEqual(await readModelsConfig(configPath), { providers: {} });

  await writeFile(configPath, "   \n", "utf8");
  assert.deepEqual(await readModelsConfig(configPath), { providers: {} });
});

test("writeModelsConfig writes 0600 atomically and keeps a backup", async () => {
  const configPath = await tempConfigPath();
  await writeFile(configPath, JSON.stringify({ providers: {} }), "utf8");

  const { backupPath } = await writeModelsConfig(configPath, { providers: { a: { apiKey: "secret" } } });

  assert.equal((await stat(configPath)).mode & 0o777, 0o600);
  assert.equal((await stat(backupPath)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(backupPath, "utf8")), { providers: {} });

  const files = await readdir(join(configPath, ".."));
  assert.deepEqual(files.filter((name) => name.endsWith(".tmp")), []);
});

test("importModels writes a usable config with the model schema", async () => {
  const configPath = await tempConfigPath();
  const result = await importModels({
    provider: "openai",
    baseUrl: "https://api.openai.com",
    apiKey: "key",
    configPath,
    enrich: false,
    fetchedModels: [{ id: "gpt-4o-mini", contextWindow: 128000, maxTokens: 16384 }],
    discoveredEndpoint: "https://api.openai.com/v1/models"
  });

  assert.equal(result.baseUrl, "https://api.openai.com/v1");
  const written = JSON.parse(await readFile(configPath, "utf8"));
  assert.equal(written.$schema, MODELS_SCHEMA_URL);
  assert.equal(written.providers.openai.baseUrl, "https://api.openai.com/v1");
  assert.deepEqual(written.providers.openai.models.map((m) => m.id), ["gpt-4o-mini"]);
  assert.equal((await stat(configPath)).mode & 0o777, 0o600);
});

test("importModels dry run writes nothing and reports estimated metadata", async () => {
  const configPath = await tempConfigPath();
  const result = await importModels({
    provider: "local",
    baseUrl: "http://localhost:11434/v1",
    configPath,
    dryRun: true,
    enrich: false,
    fetchedModels: [{ id: "some-model" }],
    discoveredEndpoint: "http://localhost:11434/v1/models"
  });

  await assert.rejects(() => readFile(configPath, "utf8"));
  assert.equal(result.dryRun, true);
  assert.deepEqual(result.estimatedModels.map((item) => item.id), ["some-model"]);
  assert.deepEqual(result.estimatedModels[0].missing, ["contextWindow", "maxTokens"]);
});

test("importModels requires a provider and a base url", async () => {
  await assert.rejects(() => importModels({ baseUrl: "https://x.test" }), /Provider name is required/);
  await assert.rejects(() => importModels({ provider: "p" }), /Base URL is required/);
  await assert.rejects(
    () => importModels({ provider: "p", baseUrl: "https://x.test", fetchedModels: [] }),
    /empty model list/
  );
});

test("fetchModelsResult reports authentication failures instead of a generic error", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async (url) => new Response(JSON.stringify({ error: { message: "Incorrect API key provided.", code: "invalid_api_key" } }), { status: 401, headers: { "content-type": "application/json" } });

  await assert.rejects(
    () => fetchModelsResult("https://api.test", "bad-key"),
    (error) => {
      // The provider's own wording must survive into the error.
      assert.match(error.message, /Authentication rejected \(HTTP 401\)/);
      assert.match(error.message, /Incorrect API key provided\./);
      assert.match(error.message, /check the API key/i);
      return true;
    }
  );
});

test("getModelListEndpoints does not probe /v1/v1/models for a /v1 base URL", () => {
  const endpoints = getModelListEndpoints("https://dashscope.aliyuncs.com/compatible-mode/v1");
  assert.deepEqual(endpoints, [
    "https://dashscope.aliyuncs.com/compatible-mode/v1/models",
    "https://dashscope.aliyuncs.com/compatible-mode/v1/api/models",
    "https://dashscope.aliyuncs.com/compatible-mode/v1/api/tags"
  ]);
  assert.ok(getModelListEndpoints("https://api.openai.com").includes("https://api.openai.com/v1/models"));
});

test("fetchModelsResult returns the endpoint that answered", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async (url) => {
    if (String(url) === "http://localhost:11434/v1/models") {
      return new Response(JSON.stringify({ data: [{ id: "qwen2.5-coder:7b" }] }), { status: 200 });
    }
    return new Response("", { status: 404 });
  };

  const result = await fetchModelsResult("http://localhost:11434");
  assert.equal(result.endpoint, "http://localhost:11434/v1/models");
  assert.deepEqual(result.models.map((model) => model.id), ["qwen2.5-coder:7b"]);
});

test("getDefaultModelsConfigPath honours PI_CODING_AGENT_DIR", (t) => {
  const previous = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previous;
    }
  });

  process.env.PI_CODING_AGENT_DIR = "/tmp/agent-dir";
  assert.equal(getDefaultModelsConfigPath(), join("/tmp/agent-dir", "models.json"));
});

test("resolveConfigPath expands ~ and falls back to the default", async () => {
  const { homedir } = await import("node:os");
  const { join } = await import("node:path");
  assert.equal(resolveConfigPath("~/.pi/agent/models.json"), join(homedir(), ".pi/agent/models.json"));
  assert.equal(resolveConfigPath("/tmp/custom.json"), "/tmp/custom.json");
  assert.equal(resolveConfigPath(), getDefaultModelsConfigPath());
});

test("writeModelsConfig creates missing directories", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pimodel-test-"));
  const configPath = join(directory, "nested", "models.json");
  await mkdir(join(directory, "nested"), { recursive: true });
  await writeModelsConfig(configPath, { providers: {} });
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")), { providers: {} });
});

test("presets expose known providers and report unknown names", () => {
  assert.deepEqual(presetNames().sort(), ["bailian", "bailian-dashscope", "bailian-intl", "deepseek"]);
  assert.equal(resolvePreset("DeepSeek").id, "deepseek");
  assert.equal(resolvePreset("deepseek").builtIn, true);
  assert.equal(resolvePreset("bailian").builtIn, false);
  assert.equal(
    resolvePreset("bailian").baseUrl,
    "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
  );
  assert.equal(resolvePreset("bailian-dashscope").baseUrl, "https://dashscope.aliyuncs.com/compatible-mode/v1");
  assert.equal(resolvePreset("bailian-intl").baseUrl, "https://dashscope-intl.aliyuncs.com/compatible-mode/v1");
  for (const name of ["bailian", "bailian-dashscope", "bailian-intl"]) {
    assert.deepEqual(resolvePreset(name).compat, { thinkingFormat: "qwen" });
    assert.match(resolvePreset(name).authHint, /--preset bailian/);
  }
  assert.equal(resolvePreset("nope"), undefined);
  assert.equal(resolvePreset(""), undefined);
  assert.equal(listPresets().length, 4);
});

test("preset base URLs are usable once pi appends /chat/completions", () => {
  // The compatible-mode gateways need the /v1 segment; DeepSeek accepts the
  // bare host and pi's own catalog stores it that way.
  for (const preset of listPresets()) {
    if (preset.builtIn) {
      continue;
    }
    assert.match(preset.baseUrl, /\/v1$/, preset.id);
  }
  assert.equal(resolvePreset("deepseek").baseUrl, "https://api.deepseek.com");
});

test("a preset baseUrl without /v1 still stores the /v1 form after discovery", () => {
  // Mirrors what happens when someone pastes .../compatible-mode by hand.
  assert.equal(
    deriveProviderBaseUrl(
      "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode",
      "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/models"
    ),
    "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
  );
});

async function writeCatalog(directory, catalog) {
  const path = join(directory, "models-store.json");
  await writeFile(path, JSON.stringify(catalog), "utf8");
  return path;
}

test("readPiCatalog indexes models by id and survives a missing or broken file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pimodel-cat-"));

  assert.equal(await readPiCatalog(join(directory, "missing.json")), undefined);

  const brokenPath = join(directory, "broken.json");
  await writeFile(brokenPath, "{not json", "utf8");
  assert.equal(await readPiCatalog(brokenPath), undefined);

  const path = await writeCatalog(directory, {
    deepseek: {
      models: [{ id: "deepseek-v4-pro", contextWindow: 1000000, maxTokens: 384000, reasoning: true }]
    },
    "weird-shape": [],
    "no-models": { models: "nope" }
  });
  const catalog = await readPiCatalog(path);

  assert.equal(catalog.byModelId.size, 1, "a lowercase id needs no duplicate key");
  assert.equal(findCatalogModel(catalog, "deepseek-v4-pro").maxTokens, 384000);
  assert.equal(findCatalogModel(catalog, "DeepSeek-V4-Pro").contextWindow, 1000000);
  assert.equal(findCatalogModel(catalog, "unknown"), undefined);
  assert.deepEqual(Object.keys(catalog.providers), ["deepseek"]);
});

test("applyCatalogMetadata fills gaps but never overrides the endpoint", () => {
  const entry = {
    contextWindow: 262144,
    maxTokens: 131072,
    reasoning: true,
    input: ["text", "image"],
    thinkingLevelMap: { high: "high", max: null },
    compat: { thinkingFormat: "qwen" },
    cost: { input: 2, output: 6, cacheRead: 0.25, cacheWrite: 2.5 }
  };

  const { model, fields } = applyCatalogMetadata({ id: "qwen3.8-max" }, entry);
  assert.equal(model.contextWindow, 262144);
  assert.equal(model.reasoning, true);
  assert.deepEqual(model.input, ["text", "image"]);
  assert.deepEqual(model.cost, entry.cost);
  assert.deepEqual(model.thinkingLevelMap, entry.thinkingLevelMap);
  assert.ok(fields.includes("contextWindow"));
  assert.ok(fields.includes("cost"));

  const endpointWins = applyCatalogMetadata(
    { id: "qwen3.8-max", contextWindow: 32000, maxTokens: 4096, reasoning: false, input: ["text"] },
    entry
  );
  assert.equal(endpointWins.model.contextWindow, 32000);
  assert.equal(endpointWins.model.maxTokens, 4096);
  assert.equal(endpointWins.model.reasoning, false);
  assert.deepEqual(endpointWins.model.input, ["text"]);
  assert.deepEqual(endpointWins.fields, ["thinkingLevelMap", "compat", "cost"]);
});

test("applyCatalogMetadata copies cost only when every required sub-field exists", () => {
  const { model } = applyCatalogMetadata({ id: "x" }, { cost: { input: 1, output: 2 } });
  assert.equal(model.cost, undefined);
});

test("convertToPiModels carries catalog-only fields into models.json", () => {
  const [model] = convertToPiModels([{
    id: "qwen3.8-max",
    contextWindow: 262144,
    maxTokens: 131072,
    reasoning: true,
    input: ["text", "image"],
    thinkingLevelMap: { high: "high" },
    compat: { thinkingFormat: "qwen" },
    cost: { input: 2, output: 6, cacheRead: 0.25, cacheWrite: 2.5 }
  }]);

  assert.deepEqual(model.thinkingLevelMap, { high: "high" });
  assert.deepEqual(model.compat, { thinkingFormat: "qwen" });
  assert.deepEqual(model.cost, { input: 2, output: 6, cacheRead: 0.25, cacheWrite: 2.5 });
});

test("mergeProviderConfig skipModels creates a provider without a models array", () => {
  const result = mergeProviderConfig({ providers: {} }, {
    provider: "deepseek",
    baseUrl: "https://api.deepseek.com",
    apiKey: "sk-1",
    api: DEFAULT_API,
    skipModels: true,
    models: []
  });

  assert.equal(result.createdProvider, true);
  assert.equal("models" in result.config.providers.deepseek, false, "pi's catalog must stay authoritative");
  assert.deepEqual(result.config.providers.deepseek, {
    baseUrl: "https://api.deepseek.com",
    api: DEFAULT_API,
    apiKey: "sk-1"
  });
});

test("mergeProviderConfig skipModels rotates the key without touching models or baseUrl", () => {
  const config = {
    providers: {
      deepseek: { baseUrl: "https://proxy.test/v1", api: DEFAULT_API, apiKey: "old", models: [{ id: "kept" }] }
    }
  };

  const result = mergeProviderConfig(config, {
    provider: "deepseek",
    presetId: "deepseek",
    baseUrl: "https://api.deepseek.com",
    apiKey: "new",
    api: DEFAULT_API,
    skipModels: true,
    models: []
  });

  assert.equal(result.providerName, "deepseek");
  assert.equal(result.config.providers.deepseek.apiKey, "new");
  assert.equal(result.config.providers.deepseek.baseUrl, "https://proxy.test/v1");
  assert.deepEqual(result.config.providers.deepseek.models, [{ id: "kept" }]);
  assert.deepEqual(result.warnings, [], "the stored endpoint is simply left alone");
});

test("importModels skipModels skips discovery entirely", async () => {
  const configPath = await tempConfigPath();
  const result = await importModels({
    provider: "deepseek",
    baseUrl: "https://api.deepseek.com",
    apiKey: "sk-key",
    configPath,
    skipModels: true
  });

  assert.equal(result.credentialOnly, true);
  assert.deepEqual(result.piModels, []);
  const written = JSON.parse(await readFile(configPath, "utf8"));
  assert.equal("models" in written.providers.deepseek, false);
  assert.equal(written.providers.deepseek.apiKey, "sk-key");
});

test("importModels copies catalog metadata for models the endpoint underspecifies", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pimodel-imp-"));
  const configPath = join(directory, "models.json");
  const path = await writeCatalog(directory, {
    "qwen-token-plan": {
      models: [{ id: "qwen3.8-max", contextWindow: 262144, maxTokens: 131072, reasoning: true, input: ["text", "image"] }]
    }
  });

  const result = await importModels({
    provider: "bailian",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    apiKey: "sk",
    compat: { thinkingFormat: "qwen" },
    catalog: await readPiCatalog(path),
    configPath,
    enrich: false,
    fetchedModels: [{ id: "qwen3.8-max" }, { id: "mystery" }],
    discoveredEndpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1/models"
  });

  assert.deepEqual([...result.catalogFields.keys()], ["qwen3.8-max"]);
  const written = JSON.parse(await readFile(configPath, "utf8"));
  const [catalogued, untouched] = written.providers.bailian.models;
  assert.equal(catalogued.contextWindow, 262144);
  assert.equal(catalogued.maxTokens, 131072);
  assert.deepEqual(catalogued.input, ["text", "image"]);
  assert.equal(catalogued.reasoning, true);
  assert.equal(untouched.contextWindow, 8192, "still conservative when nothing is known");
  assert.deepEqual(written.providers.bailian.compat, { thinkingFormat: "qwen" });
});

test("importModels drops a model compat that is identical to the provider compat", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pimodel-dedupe-"));
  const configPath = join(directory, "models.json");
  const path = await writeCatalog(directory, {
    "qwen-token-plan": {
      models: [
        { id: "same", compat: { thinkingFormat: "qwen" }, contextWindow: 1000, maxTokens: 100 },
        { id: "different", compat: { thinkingFormat: "qwen", supportsStore: false }, contextWindow: 1000, maxTokens: 100 }
      ]
    }
  });

  await importModels({
    provider: "bailian",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    apiKey: "sk",
    compat: { thinkingFormat: "qwen" },
    catalog: await readPiCatalog(path),
    configPath,
    enrich: false,
    fetchedModels: [{ id: "same" }, { id: "different" }],
    discoveredEndpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1/models"
  });

  const written = JSON.parse(await readFile(configPath, "utf8"));
  const [same, different] = written.providers.bailian.models;
  assert.equal("compat" in same, false, "identical to the provider-level compat");
  assert.deepEqual(different.compat, { thinkingFormat: "qwen", supportsStore: false });
  assert.deepEqual(written.providers.bailian.compat, { thinkingFormat: "qwen" });
});

test("preset helpers are reachable from the package entry point", async () => {
  const core = await import("../src/core.js");
  assert.deepEqual(core.presetNames().sort(), ["bailian", "bailian-dashscope", "bailian-intl", "deepseek"]);
  assert.equal(core.resolvePreset("deepseek").builtIn, true);
  assert.equal(core.PROVIDER_PRESETS["bailian-dashscope"].baseUrl, "https://dashscope.aliyuncs.com/compatible-mode/v1");
  assert.equal(core.listPresets().length, 4);
});
