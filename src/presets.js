/**
 * Known OpenAI-compatible providers, so the common case is "paste an API key"
 * instead of "look up the base URL again".
 *
 * `builtIn` marks a provider whose models pi already ships in its own catalog.
 * For those, pimodel must not write a `models` array: pi replaces a catalog
 * model with any `models` entry that shares its id, so writing our thinner
 * entries would drop cost, thinkingLevelMap, input limits and compat settings.
 * Such a preset therefore only writes the credential (credential-only mode).
 */
export const PROVIDER_PRESETS = {
  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    api: "openai-completions",
    apiKeyEnv: "DEEPSEEK_API_KEY",
    builtIn: true
  },
  bailian: {
    id: "bailian",
    label: "Alibaba Cloud Bailian (DashScope, Beijing)",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    api: "openai-completions",
    apiKeyEnv: "DASHSCOPE_API_KEY",
    builtIn: false,
    // Bailian switches thinking with a top-level `enable_thinking` field, which
    // is what pi's "qwen" thinking format sends.
    compat: { thinkingFormat: "qwen" },
    authHint: "Bailian keys are region-bound: a key issued in Singapore only works with --preset bailian-intl."
  },
  "bailian-intl": {
    id: "bailian-intl",
    label: "Alibaba Cloud Model Studio (DashScope, Singapore)",
    baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    api: "openai-completions",
    apiKeyEnv: "DASHSCOPE_API_KEY",
    builtIn: false,
    compat: { thinkingFormat: "qwen" },
    authHint: "Bailian keys are region-bound: a key issued in Beijing only works with --preset bailian."
  }
};

export function listPresets() {
  return Object.values(PROVIDER_PRESETS);
}

export function resolvePreset(name) {
  const key = String(name ?? "").trim().toLowerCase();
  if (!key) {
    return undefined;
  }
  return PROVIDER_PRESETS[key];
}

export function presetNames() {
  return Object.keys(PROVIDER_PRESETS);
}
