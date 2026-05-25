#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { clearScreenDown, cursorTo, emitKeypressEvents } from "node:readline";
import { stdin as input, stdout as output } from "node:process";
import { fetchModels, importModels } from "./core.js";

const VERSION = "0.2.0";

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
  return await new Promise((resolve, reject) => {
    emitKeypressEvents(input);
    if (typeof input.setRawMode === "function") {
      input.setRawMode(true);
    }
    input.resume();
    output.write("\x1b[?25l");

    const state = {
      cursor: 0,
      selected: new Set(),
      done: false
    };

    const cleanup = () => {
      if (state.done) {
        return;
      }
      state.done = true;
      input.off("keypress", onKeypress);
      input.pause();
      if (typeof input.setRawMode === "function") {
        input.setRawMode(false);
      }
      output.write("\x1b[?25h");
      output.write("\n");
    };

    const finish = (selection) => {
      cleanup();
      resolve(selection);
    };

    const cancel = (message) => {
      cleanup();
      reject(new Error(message));
    };

    const render = () => {
      cursorTo(output, 0, 0);
      clearScreenDown(output);

      const width = Math.max(output.columns || 80, 40);
      output.write("Select models to import\n");
      output.write("Space toggle  Enter confirm  a all  n none  q cancel\n");
      output.write(`Selected ${state.selected.size}/${models.length}\n\n`);

      for (const [index, model] of models.entries()) {
        const active = index === state.cursor ? ">" : " ";
        const checked = state.selected.has(index) ? "[x]" : "[ ]";
        const limits = [
          model.contextWindow ? `ctx=${model.contextWindow}` : undefined,
          model.maxTokens ? `out=${model.maxTokens}` : undefined
        ].filter(Boolean).join(", ");
        const line = `${active} ${checked} ${model.id} (${model.ownedBy})${limits ? ` [${limits}]` : ""}`;
        output.write(`${truncateForWidth(line, width)}\n`);
      }
    };

    const toggleCurrent = () => {
      if (state.selected.has(state.cursor)) {
        state.selected.delete(state.cursor);
      } else {
        state.selected.add(state.cursor);
      }
    };

    const selectAll = () => {
      state.selected = new Set(models.map((_, index) => index));
    };

    const selectNone = () => {
      state.selected.clear();
    };

    const resolveSelection = () => {
      if (state.selected.size === 0) {
        state.selected.add(state.cursor);
      }

      const selectedIndexes = Array.from(state.selected.values()).sort((a, b) => a - b);
      if (selectedIndexes.length === models.length) {
        finish({ allModels: true });
        return;
      }
      finish({ modelIds: selectedIndexes.map((index) => models[index].id) });
    };

    const onKeypress = (_char, key) => {
      if (!key) {
        return;
      }

      switch (key.name) {
        case "up":
        case "k":
          state.cursor = (state.cursor - 1 + models.length) % models.length;
          render();
          return;
        case "down":
        case "j":
          state.cursor = (state.cursor + 1) % models.length;
          render();
          return;
        case "space":
          toggleCurrent();
          render();
          return;
        case "return":
          resolveSelection();
          return;
        case "a":
          selectAll();
          render();
          return;
        case "n":
          selectNone();
          render();
          return;
        case "q":
        case "escape":
          cancel("Model selection cancelled");
          return;
        case "c":
          if (key.ctrl) {
            cancel("Model selection cancelled");
          }
          return;
        default:
          return;
      }
    };

    input.on("keypress", onKeypress);
    render();
  });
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

function truncateForWidth(text, width) {
  if (text.length <= width) {
    return text;
  }
  if (width <= 1) {
    return text.slice(0, width);
  }
  return `${text.slice(0, width - 1)}…`;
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
  a             Select all
  n             Clear selection
  q             Cancel
`);
}

main().catch((error) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
