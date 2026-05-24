#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
  fetchModels,
  getDefaultModelsConfigPath,
  importModels,
  type ImportOptions,
  type RemoteModel
} from "./core.js";

interface CliOptions {
  baseUrl?: string;
  apiKey?: string;
  provider?: string;
  models?: string;
  configPath?: string;
  api?: string;
  enrich: boolean;
  dryRun: boolean;
  list: boolean;
  replaceExisting: boolean;
  includeProviderPrefix: boolean;
  help: boolean;
  version: boolean;
}

const VERSION = "0.1.0";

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

  if (options.list) {
    await listModels(options);
    return;
  }

  const importOptions = await collectImportOptions(options);
  const result = await importModels(importOptions, (message) => console.error(`- ${message}`));

  if (result.dryRun) {
    console.log(JSON.stringify({ providers: { [result.matchedProvider ?? result.provider]: { baseUrl: result.baseUrl, models: result.piModels } } }, null, 2));
  }

  const action = result.createdProvider ? "created provider" : "updated provider";
  console.error(`${action}: ${result.matchedProvider ?? result.provider}`);
  console.error(`config: ${result.configPath}`);
  console.error(`selected: ${result.selectedModels.length}`);
  console.error(`added: ${result.addedModels.length}, updated: ${result.updatedModels.length}, skipped: ${result.skippedModels.length}`);
}

async function listModels(options: CliOptions) {
  const baseUrl = options.baseUrl ?? await promptValue("Base URL");
  const apiKey = options.apiKey ?? await promptValue("API Key", { required: false, secret: true });
  const models = await fetchModels(baseUrl, apiKey, (message) => console.error(`- ${message}`));
  printModelTable(models);
}

async function collectImportOptions(options: CliOptions): Promise<ImportOptions> {
  const interactive = !options.baseUrl || options.apiKey === undefined || !options.provider || !options.models;

  if (!interactive) {
    return buildImportOptions(options);
  }

  const baseUrl = options.baseUrl ?? await promptValue("Base URL");
  const apiKey = options.apiKey ?? await promptValue("API Key", { required: false, secret: true });
  const provider = options.provider ?? await promptValue("Provider name");

  console.error("\nFetching models...");
  const models = await fetchModels(baseUrl, apiKey, (message) => console.error(`- ${message}`));
  if (models.length === 0) {
    throw new Error("No models found");
  }

  printModelTable(models);
  const selection = options.models ?? await promptValue("Models to import (all, numbers, or model IDs)", { defaultValue: "all" });

  return buildImportOptions({
    ...options,
    baseUrl,
    apiKey,
    provider,
    models: selection
  });
}

function buildImportOptions(options: CliOptions): ImportOptions {
  if (!options.baseUrl) {
    throw new Error("--base-url is required");
  }
  if (options.apiKey === undefined) {
    throw new Error("--api-key is required; pass an empty string for local providers");
  }
  if (!options.provider) {
    throw new Error("--provider is required");
  }

  const selection = parseModelSelection(options.models ?? "all");
  return {
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    provider: options.provider,
    configPath: options.configPath,
    api: options.api,
    enrich: options.enrich,
    dryRun: options.dryRun,
    replaceExisting: options.replaceExisting,
    includeProviderPrefix: options.includeProviderPrefix,
    ...selection
  };
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {
    enrich: true,
    dryRun: false,
    list: false,
    replaceExisting: false,
    includeProviderPrefix: false,
    help: false,
    version: false
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    switch (arg) {
      case "--base-url":
        options.baseUrl = readValue(args, ++index, arg);
        break;
      case "--api-key":
        options.apiKey = readValue(args, ++index, arg);
        break;
      case "--provider":
        options.provider = readValue(args, ++index, arg);
        break;
      case "--models":
        options.models = readValue(args, ++index, arg);
        break;
      case "--config":
        options.configPath = readValue(args, ++index, arg);
        break;
      case "--api":
        options.api = readValue(args, ++index, arg);
        break;
      case "--dry-run":
        options.dryRun = true;
        break;
      case "--list":
        options.list = true;
        break;
      case "--replace-existing":
        options.replaceExisting = true;
        break;
      case "--provider-prefix":
        options.includeProviderPrefix = true;
        break;
      case "--no-enrich":
        options.enrich = false;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      case "--version":
      case "-v":
        options.version = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  return options;
}

function readValue(args: string[], index: number, flag: string): string {
  const value = args[index];
  if (value === undefined) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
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

  return { modelIndexes, modelIds };
}

async function promptValue(label: string, options: { required?: boolean; secret?: boolean; defaultValue?: string } = {}): Promise<string> {
  const required = options.required ?? true;
  const rl = createInterface({ input, output });
  const suffix = options.defaultValue ? ` (${options.defaultValue})` : "";
  const answer = await rl.question(`${label}${suffix}: `);
  rl.close();

  const value = answer.trim() || options.defaultValue || "";
  if (required && !value) {
    throw new Error(`${label} is required`);
  }
  return value;
}

function printModelTable(models: RemoteModel[]) {
  console.error(`\nAvailable models (${models.length}):`);
  for (const [index, model] of models.entries()) {
    const limits = [
      model.contextWindow ? `ctx=${model.contextWindow}` : undefined,
      model.maxTokens ? `out=${model.maxTokens}` : undefined
    ].filter(Boolean).join(", ");
    console.error(`${String(index + 1).padStart(3, " ")}. ${model.id} (${model.ownedBy})${limits ? ` [${limits}]` : ""}`);
  }
  console.error("");
}

function printHelp() {
  console.log(`pimpo ${VERSION}

Import OpenAI-compatible provider models into PI models.json.

Usage:
  pimpo
  pimpo --base-url <url> --api-key <key> --provider <name> --models all
  pimpo --list --base-url <url> [--api-key <key>]

Options:
  --base-url <url>        Provider base URL
  --api-key <key>         API key; pass "" for local providers
  --provider <name>       PI provider name
  --models <selection>    all, indexes, or IDs. Example: all | 1,3 | gpt-4.1,qwen3
  --config <path>         models.json path (default: ${getDefaultModelsConfigPath()})
  --api <type>            PI API type (default: openai-completions)
  --list                  List remote models and exit
  --dry-run               Print generated provider snippet without writing
  --replace-existing      Replace existing model entries with the same id
  --provider-prefix       Save model IDs as provider/model-id
  --no-enrich             Skip per-model detail metadata requests
  --help, -h              Show help
  --version, -v           Show version
`);
}

main().catch((error) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
