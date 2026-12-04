import assert from "node:assert/strict";
import test from "node:test";
import {
  EndOfInputError,
  UsageError,
  createLineFeed,
  formatModelDescription,
  parseArgs,
  parseModelSelection,
  parseModelsFlag,
  validateAnswer,
  validateBaseUrl,
  validateProviderName
} from "../src/cli-helpers.js";

function createFakeReadline() {
  const handlers = {};
  const rl = {
    on(event, handler) {
      handlers[event] = handler;
      return rl;
    },
    close() {
      handlers.close?.();
    },
    emitLine(line) {
      handlers.line?.(line);
    },
    emitClose() {
      handlers.close?.();
    }
  };
  return rl;
}

function makeFeed(overrides = {}) {
  const rl = createFakeReadline();
  const feed = createLineFeed(null, {
    eofMessage: "stdin closed",
    createInterface: () => rl,
    ...overrides
  });
  return { rl, feed };
}

test("parseArgs reads the remaining boolean flags and the preset positional", () => {
  assert.deepEqual(parseArgs(["--help"]), { help: true });
  assert.deepEqual(parseArgs(["-h"]), { help: true });
  assert.deepEqual(parseArgs(["--version"]), { version: true });
  assert.deepEqual(parseArgs(["-v"]), { version: true });
  assert.deepEqual(parseArgs(["--dry-run", "--no-enrich"]), { dryRun: true, noEnrich: true });
  assert.deepEqual(parseArgs(["bailian"]), { preset: "bailian" });
  assert.deepEqual(parseArgs(["bailian", "--api-key", "k"]), { apiKey: "k", preset: "bailian" });
});

test("deprecated flags keep working and report themselves", () => {
  assert.deepEqual(parseArgs(["--all"]).models, "all");
  assert.deepEqual(parseArgs(["--credential-only"]).models, "none");
  assert.equal(parseArgs(["--preset", "deepseek"]).preset, "deepseek");
  assert.equal(parseArgs(["--preset", "deepseek"]).deprecations.length, 1);
  const legacy = parseArgs(["--replace", "--allow-settings-change"]);
  assert.equal(legacy.deprecations.length, 2);
  assert.equal(legacy.replaceExisting, undefined);
});

test("only one positional preset is accepted", () => {
  assert.throws(() => parseArgs(["bailian", "deepseek"]), /Only one provider preset/);
});

test("parseModelsFlag treats none as skip and delegates the rest", () => {
  assert.deepEqual(parseModelsFlag("none"), { skipModels: true });
  assert.deepEqual(parseModelsFlag(""), { allModels: true });
  assert.deepEqual(parseModelsFlag("all"), { allModels: true });
  assert.deepEqual(parseModelsFlag("1,3"), { modelIndexes: [1, 3], modelIds: [] });
  assert.equal(parseModelsFlag(undefined), undefined);
});

test("parseArgs reads value flags in both space and equals forms", () => {
  assert.deepEqual(
    parseArgs(["--base-url", "https://x.test", "--api-key", "k", "--provider", "p", "--api", "a", "--models", "all", "--config", "/tmp/c.json"]),
    { baseUrl: "https://x.test", apiKey: "k", provider: "p", api: "a", models: "all", configPath: "/tmp/c.json" }
  );
  assert.deepEqual(parseArgs(["--base-url=https://x.test", "--api-key="]), { baseUrl: "https://x.test", apiKey: "" });
});

test("parseArgs rejects a missing value and unknown options", () => {
  assert.throws(() => parseArgs(["--base-url"]), (error) => error instanceof UsageError && /--base-url requires a value/.test(error.message));
  assert.throws(() => parseArgs(["--nope"]), (error) => error instanceof UsageError && /Unknown option: --nope/.test(error.message));
});

test("parseModelSelection treats empty and 'all' as import-everything", () => {
  assert.deepEqual(parseModelSelection(""), { allModels: true });
  assert.deepEqual(parseModelSelection("all"), { allModels: true });
  assert.deepEqual(parseModelSelection("  ALL  "), { allModels: true });
  assert.deepEqual(parseModelSelection("1, all, 2"), { allModels: true });
});

test("parseModelSelection splits numbers, ranges, and model ids", () => {
  assert.deepEqual(parseModelSelection("1,3"), { modelIndexes: [1, 3], modelIds: [] });
  assert.deepEqual(parseModelSelection("1-3"), { modelIndexes: [1, 2, 3], modelIds: [] });
  assert.deepEqual(parseModelSelection("1 3"), { modelIndexes: [1, 3], modelIds: [] });
  assert.deepEqual(parseModelSelection("1,gpt-x,3-4"), { modelIndexes: [1, 3, 4], modelIds: ["gpt-x"] });
});

test("parseModelSelection rejects a descending range", () => {
  assert.throws(() => parseModelSelection("5-3"), (error) => error instanceof UsageError && /Invalid model range: 5-3/.test(error.message));
});

test("validateAnswer enforces required values and delegates to a validator", () => {
  assert.equal(validateAnswer("", { message: "Name", allowEmpty: false }), "Name is required");
  assert.equal(validateAnswer("   ", { message: "Name", allowEmpty: false }), "Name is required");
  assert.equal(validateAnswer("", { message: "Key", allowEmpty: true }), undefined);
  assert.equal(validateAnswer("x", { message: "Name", validate: () => "bad value" }), "bad value");
  assert.equal(validateAnswer("x", { message: "Name", validate: () => undefined }), undefined);
});

test("validateBaseUrl accepts http(s) and rejects everything else", () => {
  assert.equal(validateBaseUrl("http://localhost:11434"), undefined);
  assert.equal(validateBaseUrl("https://api.openai.com/v1"), undefined);
  assert.match(validateBaseUrl("ftp://x.test"), /http:\/\/ or https:\/\//);
  assert.match(validateBaseUrl("not a url"), /valid URL/);
});

test("validateProviderName accepts dots, dashes, and underscores only", () => {
  assert.equal(validateProviderName("openai"), undefined);
  assert.equal(validateProviderName("my-provider.v2_ok"), undefined);
  assert.match(validateProviderName("bad name"), /letters, digits, dots, dashes, and underscores/);
  assert.match(validateProviderName("has/slash"), /letters, digits, dots, dashes, and underscores/);
});

test("formatModelDescription joins the fields that are present", () => {
  assert.equal(formatModelDescription({ ownedBy: "owner", contextWindow: 100, maxTokens: 50 }), "owner | ctx=100 | out=50");
  assert.equal(formatModelDescription({ contextWindow: 100 }), "ctx=100");
  assert.equal(formatModelDescription({}), "");
});

test("createLineFeed buffers lines that arrive before any read (piped stdin)", async () => {
  const { rl, feed } = makeFeed();
  rl.emitLine("url");
  rl.emitLine("key");
  rl.emitLine("name");
  rl.emitClose();

  assert.equal(await feed.next(), "url");
  assert.equal(await feed.next(), "key");
  assert.equal(await feed.next(), "name");
});

test("createLineFeed resolves a pending read when a line arrives", async () => {
  const { rl, feed } = makeFeed();
  const pending = feed.next("prompt: ");
  rl.emitLine("hello");
  assert.equal(await pending, "hello");
});

test("createLineFeed rejects after close with no buffered lines", async () => {
  const { rl, feed } = makeFeed();
  rl.emitClose();
  await assert.rejects(() => feed.next(), (error) => error instanceof EndOfInputError && /stdin closed/.test(error.message));
});

test("createLineFeed rejects a pending read when the stream closes", async () => {
  const { rl, feed } = makeFeed();
  const pending = feed.next("prompt: ");
  rl.emitClose();
  await assert.rejects(() => pending, (error) => error instanceof EndOfInputError && /stdin closed/.test(error.message));
});

test("createLineFeed writes prompts through onPrompt", async () => {
  const prompts = [];
  const { rl, feed } = makeFeed({ onPrompt: (text) => prompts.push(text) });
  rl.emitLine("x");
  await feed.next("Name: ");
  assert.deepEqual(prompts, ["Name: "]);
});
