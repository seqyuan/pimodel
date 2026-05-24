import type { ExtensionAPI, ProviderConfig } from "@earendil-works/pi-coding-agent";
import {
  fetchModels,
  getDefaultModelsConfigPath,
  importModels,
  type ImportOptions
} from "./core.js";

export default function pimpoExtension(pi: ExtensionAPI) {
  pi.registerCommand("pimpo", {
    description: "Import OpenAI-compatible models into PI models.json",
    handler: async (args, ctx) => {
      try {
        const parsed = parseCommandArgs(args);
        const baseUrl = parsed.baseUrl ?? await ctx.ui.input("Base URL");
        if (!baseUrl) {
          ctx.ui.notify("Base URL is required", "error");
          return;
        }

        const apiKey = parsed.apiKey ?? await ctx.ui.input("API Key", "empty for local providers");
        const provider = parsed.provider ?? await ctx.ui.input("Provider name");
        if (!provider) {
          ctx.ui.notify("Provider name is required", "error");
          return;
        }

        ctx.ui.notify("Fetching models...", "info");
        const models = await fetchModels(baseUrl, apiKey ?? "");
        if (models.length === 0) {
          ctx.ui.notify("No models found", "error");
          return;
        }

        const selection = parsed.models ?? await ctx.ui.select("Models to import", [
          "all",
          ...models.map((model) => model.id)
        ]);
        if (!selection) {
          return;
        }

        const importOptions: ImportOptions = {
          baseUrl,
          apiKey: apiKey ?? "",
          provider,
          configPath: parsed.configPath,
          enrich: parsed.enrich,
          replaceExisting: parsed.replaceExisting,
          includeProviderPrefix: parsed.includeProviderPrefix,
          ...parseModelSelection(selection)
        };

        const result = await importModels(importOptions);

        pi.registerProvider(result.matchedProvider ?? result.provider, {
          baseUrl: result.baseUrl,
          apiKey: apiKey ?? "",
          api: "openai-completions",
          models: result.piModels.map((model) => ({
            id: model.id,
            name: model.name,
            reasoning: model.reasoning ?? false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: model.contextWindow,
            maxTokens: model.maxTokens
          }))
        } satisfies ProviderConfig);

        ctx.ui.notify(
          `Imported ${result.addedModels.length} model(s), skipped ${result.skippedModels.length}. Saved ${result.configPath}`,
          "info"
        );
      } catch (error) {
        ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
      }
    }
  });
}

function parseCommandArgs(args: string): {
  baseUrl?: string;
  apiKey?: string;
  provider?: string;
  models?: string;
  configPath?: string;
  enrich: boolean;
  replaceExisting: boolean;
  includeProviderPrefix: boolean;
} {
  const tokens = splitArgs(args);
  const parsed = {
    enrich: true,
    replaceExisting: false,
    includeProviderPrefix: false
  } as {
    baseUrl?: string;
    apiKey?: string;
    provider?: string;
    models?: string;
    configPath?: string;
    enrich: boolean;
    replaceExisting: boolean;
    includeProviderPrefix: boolean;
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    switch (token) {
      case "--base-url":
        parsed.baseUrl = requireToken(tokens, ++index, token);
        break;
      case "--api-key":
        parsed.apiKey = requireToken(tokens, ++index, token);
        break;
      case "--provider":
        parsed.provider = requireToken(tokens, ++index, token);
        break;
      case "--models":
        parsed.models = requireToken(tokens, ++index, token);
        break;
      case "--config":
        parsed.configPath = requireToken(tokens, ++index, token);
        break;
      case "--replace-existing":
        parsed.replaceExisting = true;
        break;
      case "--provider-prefix":
        parsed.includeProviderPrefix = true;
        break;
      case "--no-enrich":
        parsed.enrich = false;
        break;
      default:
        throw new Error(`Unknown /pimpo option: ${token}. Config defaults to ${getDefaultModelsConfigPath()}`);
    }
  }

  return parsed;
}

function parseModelSelection(inputValue: string): Pick<ImportOptions, "allModels" | "modelIds" | "modelIndexes"> {
  const parts = inputValue.split(/[,\s]+/).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0 || parts.some((part) => part.toLowerCase() === "all")) {
    return { allModels: true };
  }

  const modelIndexes: number[] = [];
  const modelIds: string[] = [];
  for (const part of parts) {
    if (/^\d+$/.test(part)) {
      modelIndexes.push(Number.parseInt(part, 10));
    } else {
      modelIds.push(part);
    }
  }
  return { modelIds, modelIndexes };
}

function requireToken(tokens: string[], index: number, flag: string): string {
  const token = tokens[index];
  if (token === undefined) {
    throw new Error(`${flag} requires a value`);
  }
  return token;
}

function splitArgs(args: string): string[] {
  return args.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((token) => token.replace(/^["']|["']$/g, "")) ?? [];
}
