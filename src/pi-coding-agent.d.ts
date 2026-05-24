declare module "@earendil-works/pi-coding-agent" {
  export interface ProviderModelConfig {
    id: string;
    name: string;
    api?: string;
    baseUrl?: string;
    reasoning: boolean;
    thinkingLevelMap?: unknown;
    input: ("text" | "image")[];
    cost: {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
    };
    contextWindow: number;
    maxTokens: number;
    headers?: Record<string, string>;
    compat?: unknown;
  }

  export interface ProviderConfig {
    name?: string;
    baseUrl?: string;
    apiKey?: string;
    api?: string;
    headers?: Record<string, string>;
    authHeader?: boolean;
    models?: ProviderModelConfig[];
  }

  export interface ExtensionAPI {
    registerCommand(
      name: string,
      command: {
        description?: string;
        handler: (args: string, ctx: ExtensionCommandContext) => void | Promise<void>;
      }
    ): void;
    registerProvider(name: string, config: ProviderConfig): void;
  }

  export interface ExtensionCommandContext {
    ui: {
      input(title: string, placeholder?: string): Promise<string | undefined>;
      select(title: string, options: string[]): Promise<string | undefined>;
      notify(message: string, type?: "info" | "warning" | "error"): void;
    };
  }
}
