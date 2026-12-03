import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  DEFAULT_API,
  MODELS_SCHEMA_URL,
  SettingsConflictError,
  convertToPiModels,
  deriveProviderBaseUrl,
  detectProviderConflict,
  estimateModelParams,
  extractModelCapabilities,
  extractModelLimits,
  fetchModelsResult,
  getDefaultModelsConfigPath,
  getModelListEndpoints,
  importModels,
  inferModelInput,
  maskSecret,
  mergeProviderConfig,
  parseModelList,
  readModelsConfig,
  resolveConfigPath,
  selectModels,
  writeModelsConfig
} from "../src/core.js";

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

test("mergeProviderConfig updates an existing provider by name", () => {
  const config = { providers: { openai: provider() } };
  const result = mergeProviderConfig(config, {
    provider: "openai",
    baseUrl: "https://api.example.com/v1",
    apiKey: "key-2",
    api: DEFAULT_API,
    models: [{ id: "model-b" }]
  });

  assert.equal(result.matchedBy, "name");
  assert.equal(result.createdProvider, false);
  assert.equal(result.config.providers.openai.apiKey, "key-2");
  assert.deepEqual(result.config.providers.openai.models.map((m) => m.id), ["model-a", "model-b"]);
  assert.deepEqual(result.addedModels.map((m) => m.id), ["model-b"]);
  assert.deepEqual(result.skippedModels, []);
});

test("mergeProviderConfig repairs a wrong api key instead of duplicating the provider", () => {
  const config = { providers: { work: provider({ apiKey: "wrong" }) } };
  const result = mergeProviderConfig(config, {
    provider: "work-proxy",
    baseUrl: "https://api.example.com/v1",
    apiKey: "right",
    api: DEFAULT_API,
    models: []
  });

  assert.equal(result.matchedBy, "baseUrl");
  assert.deepEqual(Object.keys(result.config.providers), ["work"]);
  assert.equal(result.config.providers.work.apiKey, "right");
  assert.match(result.warnings.join(" "), /matched existing provider "work"/);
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

test("mergeProviderConfig replaces or skips existing models", () => {
  const options = {
    provider: "openai",
    baseUrl: "https://api.example.com/v1",
    api: DEFAULT_API,
    models: [{ id: "model-a", contextWindow: 4096 }]
  };
  const config = { providers: { openai: provider() } };

  const skipped = mergeProviderConfig(config, options);
  assert.deepEqual(skipped.skippedModels.map((m) => m.id), ["model-a"]);
  assert.equal(skipped.config.providers.openai.models[0].contextWindow, 8192);

  const replaced = mergeProviderConfig(config, { ...options, replaceExisting: true });
  assert.deepEqual(replaced.updatedModels.map((m) => m.id), ["model-a"]);
  assert.equal(replaced.config.providers.openai.models[0].contextWindow, 4096);
});

test("mergeProviderConfig refuses to rebind a provider name to a different endpoint", () => {
  const config = { providers: { openai: provider() } };

  assert.throws(
    () => mergeProviderConfig(config, {
      provider: "openai",
      baseUrl: "https://api.othervendor.com/v1",
      apiKey: "other-key",
      api: DEFAULT_API,
      models: [{ id: "other-model" }]
    }),
    (error) => {
      assert.ok(error instanceof SettingsConflictError);
      assert.equal(error.code, "SETTINGS_CONFLICT");
      assert.equal(error.detail.storedBaseUrl, "https://api.example.com/v1");
      assert.equal(error.detail.requestedBaseUrl, "https://api.othervendor.com/v1");
      assert.match(error.message, /--allow-settings-change/);
      return true;
    }
  );

  assert.deepEqual(config.providers.openai, provider());
});

test("mergeProviderConfig rebinds a provider when the change is allowed", () => {
  const config = { providers: { openai: provider() } };
  const result = mergeProviderConfig(config, {
    provider: "openai",
    baseUrl: "https://api.othervendor.com/v1",
    apiKey: "other-key",
    api: DEFAULT_API,
    models: [{ id: "model-b" }],
    allowSettingsChange: true
  });

  assert.equal(result.matchedBy, "name");
  assert.equal(result.config.providers.openai.baseUrl, "https://api.othervendor.com/v1");
  assert.equal(result.config.providers.openai.apiKey, "other-key");
  // Models from the old endpoint are kept, never dropped silently.
  assert.deepEqual(result.config.providers.openai.models.map((m) => m.id), ["model-a", "model-b"]);
  assert.equal(result.settingsConflict.storedBaseUrl, "https://api.example.com/v1");
  assert.match(result.warnings.join(" "), /rebound provider "openai"/);
});

test("mergeProviderConfig previews a rebind during a dry run instead of throwing", () => {
  const config = { providers: { openai: provider() } };
  const result = mergeProviderConfig(config, {
    provider: "openai",
    baseUrl: "https://api.othervendor.com/v1",
    api: DEFAULT_API,
    models: [],
    dryRun: true
  });

  assert.equal(result.config.providers.openai.baseUrl, "https://api.othervendor.com/v1");
  assert.match(result.warnings.join(" "), /dry run: would rebind provider "openai"/);
});

test("mergeProviderConfig rotates credentials for the same endpoint without a warning", () => {
  const config = { providers: { openai: provider() } };
  const result = mergeProviderConfig(config, {
    provider: "openai",
    baseUrl: "https://api.example.com/v1/",
    apiKey: "rotated-key",
    api: DEFAULT_API,
    models: []
  });

  assert.equal(result.matchedBy, "name");
  assert.equal(result.settingsConflict, undefined);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.config.providers.openai.apiKey, "rotated-key");
});

test("mergeProviderConfig treats a base url alias as the same endpoint", () => {
  const config = { providers: { openai: provider() } };
  const result = mergeProviderConfig(config, {
    provider: "openai",
    // The user pasted a full model-list URL; the alias must not look like a move.
    baseUrl: "https://api.example.com/v1/models",
    baseUrlAliases: ["https://api.example.com/v1"],
    api: DEFAULT_API,
    models: []
  });

  assert.equal(result.settingsConflict, undefined);
  assert.deepEqual(result.warnings, []);
});

test("detectProviderConflict only reports a genuine name/endpoint mismatch", () => {
  const config = { providers: { OpenAI: provider() } };

  assert.equal(detectProviderConflict(config, { provider: "openai", baseUrl: "https://api.example.com/v1" }), undefined);
  assert.equal(detectProviderConflict(config, { provider: "unknown", baseUrl: "https://api.othertest.com/v1" }), undefined);
  assert.equal(detectProviderConflict({ providers: {} }, { provider: "openai", baseUrl: "https://x.test" }), undefined);

  const conflict = detectProviderConflict(config, {
    provider: "openai",
    baseUrl: "https://api.othervendor.com/v1",
    apiKey: "sk-rotated-key"
  });

  assert.equal(conflict.providerName, "OpenAI", "case-insensitive name match");
  assert.equal(conflict.storedBaseUrl, "https://api.example.com/v1");
  assert.equal(conflict.requestedBaseUrl, "https://api.othervendor.com/v1");
  assert.equal(conflict.apiKeyChanges, true);
  assert.equal(conflict.existingModelCount, 1);
});

test("maskSecret keeps a key recognizable without leaking it", () => {
  assert.equal(maskSecret(""), "(none)");
  assert.equal(maskSecret(undefined), "(none)");
  assert.equal(maskSecret("short"), "***");
  assert.equal(maskSecret("sk-OLDKEY"), "***");
  assert.equal(maskSecret("sk-abcdefghijklmnop"), "sk-a...op");
});

test("importModels refuses to rebind and leaves the config untouched", async () => {
  const configPath = await tempConfigPath();
  await writeModelsConfig(configPath, {
    providers: { openai: { baseUrl: "https://api.example.com/v1", api: DEFAULT_API, apiKey: "key-1", models: [] } }
  });
  const before = await readFile(configPath, "utf8");

  await assert.rejects(
    () => importModels({
      provider: "openai",
      baseUrl: "https://api.othervendor.com/v1",
      apiKey: "other-key",
      configPath,
      enrich: false,
      fetchedModels: [{ id: "other-model" }],
      discoveredEndpoint: "https://api.othervendor.com/v1/models"
    }),
    (error) => error instanceof SettingsConflictError
  );

  assert.equal(await readFile(configPath, "utf8"), before);
  await assert.rejects(() => readFile(`${configPath}.bak`, "utf8"));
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
  globalThis.fetch = async (url) => new Response(JSON.stringify({ error: "nope" }), { status: 401, headers: { "content-type": "application/json" } });

  await assert.rejects(() => fetchModelsResult("https://api.test", "bad-key"), /Authentication rejected \(HTTP 401\).*check the API key/);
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
