#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { cancel, isCancel, multiselect, select } from "@clack/prompts";
import packageJson from "../package.json" with { type: "json" };
import { fetchModels, importModels } from "./core.js";

const VERSION = packageJson.version;

async function main() {
  const args = process.argv.slice(2);

  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
    return;
  }

  if (args.includes("--version") || args.includes("-v")) {
    console.log(VERSION);
    return;
  }

  if (args.length > 0) {
    throw new Error(`Unknown option: ${args[0]}`);
  }

  await runInteractiveImport();
}

async function runInteractiveImport() {
  const baseUrl = await promptValue("Base URL");
  const apiKey = await promptValue("API Key", { required: false });
  const provider = await promptValue("Provider name");

  console.error("\nFetching models...");
  const models = await fetchModels(baseUrl, apiKey, (message) => console.error(`- ${message}`));
  if (models.length === 0) {
    throw new Error("No models found");
  }

  const selection = await promptModelSelection(models);
  const { allModels, modelIds, modelIndexes } = selection;

  const result = await importModels({
    baseUrl,
    apiKey,
    provider,
    allModels,
    modelIds,
    modelIndexes,
    fetchedModels: models
  }, (message) => console.error(`- ${message}`));

  const action = result.createdProvider ? "created provider" : "updated provider";
  console.error(`${action}: ${result.matchedProvider ?? result.provider}`);
  console.error(`config: ${result.configPath}`);
  console.error(`selected: ${result.selectedModels.length}`);
  console.error(`added: ${result.addedModels.length}, updated: ${result.updatedModels.length}, skipped: ${result.skippedModels.length}`);
}

async function promptModelSelection(models) {
  if (!input.isTTY || !output.isTTY) {
    printModelTable(models);
    const selection = await promptValue("Models to import (all, numbers, or model IDs)", { defaultValue: "all" });
    return parseModelSelection(selection);
  }

  return await pickModelsInteractive(models);
}

function parseModelSelection(inputValue) {
  const parts = inputValue.split(/[,\s]+/).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0 || parts.some((part) => part.toLowerCase() === "all")) {
    return { allModels: true };
  }

  const modelIndexes = [];
  const modelIds = [];
  for (const part of parts) {
    if (/^\d+$/.test(part)) {
      modelIndexes.push(Number.parseInt(part, 10));
    } else {
      modelIds.push(part);
    }
  }

  return { modelIndexes, modelIds };
}

async function promptValue(label, options = {}) {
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
    throw new Error("Model selection cancelled");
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
    required: false
  });

  if (isCancel(selectedIds)) {
    cancel("Model selection cancelled");
    throw new Error("Model selection cancelled");
  }
  if (selectedIds.length === 0) {
    return { allModels: true };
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

function printHelp() {
  console.log(`pimodel ${VERSION}

Import OpenAI-compatible provider models into PI models.json.

Usage:
  pimodel

The tool will interactively prompt for:
  Base URL      - Provider base URL (e.g. https://api.openai.com)
  API Key       - API key; leave empty for local providers
  Provider name - PI provider name to create or update
  Models        - Choose from the fetched model list

Options:
  --help, -h     Show help
  --version, -v  Show version

Interactive model picker:
  Up / Down     Move
  Space         Toggle current model
  Enter         Confirm selection
  0 selected    Imports all models
  Ctrl+C        Cancel

Large model catalogs are shown in a scrollable, paginated list.
`);
}

main().catch((error) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
