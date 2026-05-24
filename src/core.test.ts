import { describe, expect, it } from "vitest";
import {
  convertToPiModels,
  extractModelLimits,
  mergeProviderConfig,
  parseModelList,
  selectModels
} from "./core.js";

describe("parseModelList", () => {
  it("parses OpenAI-style data payloads and token metadata", () => {
    const models = parseModelList({
      data: [
        {
          id: "deepseek-v4",
          owned_by: "deepseek",
          context_window: "1m",
          max_output_tokens: "384k"
        }
      ]
    });

    expect(models).toEqual([
      {
        id: "deepseek-v4",
        name: "deepseek-v4",
        ownedBy: "deepseek",
        contextWindow: 1000000,
        maxTokens: 384000
      }
    ]);
  });

  it("parses Ollama-style model names", () => {
    expect(parseModelList({ models: [{ model: "llama3.2:latest", details: { parameter_size: "3.2B" } }] })).toEqual([
      {
        id: "llama3.2:latest",
        name: "llama3.2:latest",
        ownedBy: "unknown"
      }
    ]);
  });
});

describe("extractModelLimits", () => {
  it("finds nested context and output fields", () => {
    expect(extractModelLimits({
      metadata: {
        max_model_len: 128000,
        limits: {
          max_completion_tokens: "8k"
        }
      }
    })).toEqual({
      contextWindow: 128000,
      maxTokens: 8000
    });
  });
});

describe("selectModels", () => {
  const models = [
    { id: "a", name: "a", ownedBy: "x" },
    { id: "b", name: "b", ownedBy: "x" }
  ];

  it("selects by indexes and ids", () => {
    expect(selectModels(models, { modelIndexes: [1], modelIds: ["b"] }).map((model) => model.id)).toEqual(["a", "b"]);
  });
});

describe("convertToPiModels", () => {
  it("uses remote limits before fallbacks", () => {
    expect(convertToPiModels([{ id: "qwen-test", name: "Qwen", ownedBy: "x", contextWindow: 32000, maxTokens: 4000 }])).toEqual([
      {
        id: "qwen-test",
        name: "Qwen",
        contextWindow: 32000,
        maxTokens: 4000
      }
    ]);
  });

  it("falls back from model id", () => {
    expect(convertToPiModels([{ id: "llama-test", name: "Llama", ownedBy: "x" }])[0]).toMatchObject({
      contextWindow: 8192,
      maxTokens: 4096
    });
  });
});

describe("mergeProviderConfig", () => {
  it("adds new provider", () => {
    const result = mergeProviderConfig({ providers: {} }, {
      provider: "local",
      baseUrl: "http://localhost:11434/",
      apiKey: "",
      api: "openai-completions",
      models: [{ id: "llama", name: "llama", contextWindow: 8192, maxTokens: 4096 }]
    });

    expect(result.createdProvider).toBe(true);
    expect(result.config.providers.local.baseUrl).toBe("http://localhost:11434");
    expect(result.addedModels).toHaveLength(1);
  });

  it("skips existing models unless replaceExisting is true", () => {
    const initial = {
      providers: {
        local: {
          baseUrl: "http://localhost:11434",
          api: "openai-completions",
          models: [{ id: "llama", name: "old", contextWindow: 8192, maxTokens: 4096 }]
        }
      }
    };

    const skipped = mergeProviderConfig(initial, {
      provider: "local",
      baseUrl: "http://localhost:11434",
      apiKey: "",
      api: "openai-completions",
      models: [{ id: "llama", name: "new", contextWindow: 128000, maxTokens: 8192 }]
    });
    expect(skipped.skippedModels).toHaveLength(1);
    expect(skipped.config.providers.local.models?.[0].name).toBe("old");

    const replaced = mergeProviderConfig(initial, {
      provider: "local",
      baseUrl: "http://localhost:11434",
      apiKey: "",
      api: "openai-completions",
      replaceExisting: true,
      models: [{ id: "llama", name: "new", contextWindow: 128000, maxTokens: 8192 }]
    });
    expect(replaced.updatedModels).toHaveLength(1);
    expect(replaced.config.providers.local.models?.[0].name).toBe("new");
  });
});
