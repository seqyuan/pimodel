#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { fetchModels, importModels } from "./core.js";

const VERSION = "0.1.2";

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

  printModelTable(models);
  const selection = await promptValue("Models to import (all, numbers, or model IDs)", { defaultValue: "all" });
  const { allModels, modelIds, modelIndexes } = parseModelSelection(selection);

  const result = await importModels({
    baseUrl,
    apiKey,
    provider,
    allModels,
    modelIds,
    modelIndexes
  }, (message) => console.error(`- ${message}`));

  const action = result.createdProvider ? "created provider" : "updated provider";
  console.error(`${action}: ${result.matchedProvider ?? result.provider}`);
  console.error(`config: ${result.configPath}`);
  console.error(`selected: ${result.selectedModels.length}`);
  console.error(`added: ${result.addedModels.length}, updated: ${result.updatedModels.length}, skipped: ${result.skippedModels.length}`);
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

function printModelTable(models) {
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
  console.log(`pimodel ${VERSION}

Import OpenAI-compatible provider models into PI models.json.

Usage:
  pimodel

The tool will interactively prompt for:
  Base URL      - Provider base URL (e.g. https://api.openai.com)
  API Key       - API key; leave empty for local providers
  Provider name - PI provider name to create or update
  Models        - Which models to import (all, numbers, or IDs)

Options:
  --help, -h     Show help
  --version, -v  Show version
`);
}

main().catch((error) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
