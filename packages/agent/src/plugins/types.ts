import type {
  PluginContributes,
  PluginEventName,
  PluginManifest,
  PluginPermission,
  PluginSettingField,
  PluginSource,
  PluginUiContrib
} from "@hoshi/shared";

export type {
  PluginContributes,
  PluginEventName,
  PluginManifest,
  PluginPermission,
  PluginSettingField,
  PluginSource,
  PluginUiContrib
};

export type PluginPickOpts = {
  multiple?: boolean;
  directories?: boolean;
  filters?: { name: string; extensions: string[] }[];
};

export type HostAppInfo = { name: string; path: string; names: string[] };

export interface IsolatedRunRequest {
  kind: "tool" | "event";
  pluginId: string;
  mainPath: string;
  toolId?: string;
  event?: PluginEventName;
  payload?: unknown;
  args?: Record<string, unknown>;
  config: Record<string, string>;
  permissions: PluginPermission[];
}

export type IsolatedRunFn = (request: IsolatedRunRequest) => Promise<string>;

export interface LoadedPlugin {
  manifest: PluginManifest;
  source: PluginSource;
  dirName?: string;
  error?: string;
  mainPath?: string;
}

export interface LlmTool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface PluginHost {
  tools(): LlmTool[];
  execute(name: string, args: Record<string, unknown>): Promise<string>;
}
