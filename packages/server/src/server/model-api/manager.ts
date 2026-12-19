import {
  MODEL_API_PROVIDER_IDS,
  ModelApiEditableConfigSchema,
  type ModelApiConfigView,
  type ModelApiEditableConfig,
  type ModelApiStatusView,
} from "@getpaseo/protocol/model-api/model-api-messages";
import type { ProviderRuntimeSettings } from "../agent/provider-launch-config.js";
import { runLocalModelApiStatus } from "./command.js";
import { ModelApiConfigSchema, type ModelApiConfig } from "./config.js";
import type { NativeInfer } from "./route.js";
import type { ModelInvocationService } from "./service.js";
import { loadPersistedModelApiConfigSync, savePersistedModelApiConfigSync } from "./store.js";
import { getNativeInferProviderSpec } from "./native-provider.js";

export interface ModelApiManagerOptions {
  paseoHome: string;
  service: ModelInvocationService;
  resolveRuntimeSettings: (provider: string) => ProviderRuntimeSettings | undefined;
  createInfer: (provider: string, settings?: ProviderRuntimeSettings) => Promise<NativeInfer>;
}

export class ModelApiManager {
  private config: ModelApiConfig | undefined;
  private readonly inferCache = new Map<string, Promise<NativeInfer>>();
  private readonly service: ModelInvocationService;

  constructor(private readonly options: ModelApiManagerOptions) {
    this.config = loadPersistedModelApiConfigSync(options.paseoHome);
    this.service = options.service;
  }

  getConfig(): ModelApiConfig | undefined {
    return this.config;
  }

  isEnabled(): boolean {
    return this.config?.enabled === true;
  }

  getService(): ModelInvocationService {
    return this.service;
  }

  isProviderSupported(provider: string): boolean {
    return (
      getNativeInferProviderSpec(provider, this.options.resolveRuntimeSettings(provider)) !==
      undefined
    );
  }

  getStatusView(): ModelApiStatusView | null {
    if (!this.config) return null;
    return runLocalModelApiStatus(
      this.config,
      this.options.resolveRuntimeSettings(this.config.provider),
    );
  }

  getConfigView(): ModelApiConfigView | null {
    if (!this.config) return null;
    const { enabled, provider, grants, maxBodyBytes, maxConcurrency, defaultDeadlineMs } =
      this.config;
    return {
      enabled,
      provider,
      grants: grants.map((grant) => ({ alias: grant.alias, model: grant.model })),
      maxBodyBytes,
      maxConcurrency,
      defaultDeadlineMs,
      clientTokenSet: this.config.clientToken.length > 0,
      providerSupported: this.isProviderSupported(provider),
    };
  }

  saveConfig(input: ModelApiEditableConfig, clientToken?: string): ModelApiConfigView {
    const parsedInput = ModelApiEditableConfigSchema.parse(input);
    const token = clientToken?.trim();
    if (!this.config && !token) throw new Error("请设置客户端 Token");
    if (parsedInput.grants.length === 0) throw new Error("至少需要一个模型别名授权");
    const aliases = new Set<string>();
    for (const grant of parsedInput.grants) {
      if (aliases.has(grant.alias)) throw new Error(`模型别名重复：${grant.alias}`);
      aliases.add(grant.alias);
    }
    if (!MODEL_API_PROVIDER_IDS.includes(parsedInput.provider as never)) {
      throw new Error(`不支持的 Provider：${parsedInput.provider}`);
    }
    if (parsedInput.enabled && !this.isProviderSupported(parsedInput.provider)) {
      throw new Error(`Provider ${parsedInput.provider} 不支持独立零工具推理`);
    }
    const config = ModelApiConfigSchema.parse({
      ...parsedInput,
      clientToken: token || this.config!.clientToken,
    });
    savePersistedModelApiConfigSync(this.options.paseoHome, config);
    this.config = config;
    this.inferCache.clear();
    return this.getConfigView()!;
  }

  async infer(
    request: Parameters<NativeInfer>[0],
    model: string,
    signal: Parameters<NativeInfer>[2],
  ): Promise<string> {
    const config = this.config;
    if (!config?.enabled) throw new Error("model API 未开启");
    let pending = this.inferCache.get(config.provider);
    if (!pending) {
      const settings = this.options.resolveRuntimeSettings(config.provider);
      pending = this.options.createInfer(config.provider, settings);
      this.inferCache.set(config.provider, pending);
    }
    const backend = await pending;
    return backend(request, model, signal);
  }
}
