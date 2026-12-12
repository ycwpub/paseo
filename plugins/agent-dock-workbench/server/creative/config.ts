import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import { endpointSchema, type Endpoint, type ModelState } from "../../shared/creative.js";
import { DurableStore } from "../store.js";
import { normalizeUrl } from "./llm.js";

interface Candidate extends Endpoint {
  id: string;
  source: string;
  label: string;
}
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

export class ModelConfig {
  private readonly store: DurableStore<{ endpoint?: Endpoint }>;
  private candidates: Candidate[] = [];
  private diagnostics: string[] = [];
  constructor(
    file: string,
    private readonly options: { home?: string; env?: NodeJS.ProcessEnv } = {},
  ) {
    this.store = new DurableStore(
      file,
      z.object({ endpoint: endpointSchema.optional() }),
      () => ({}),
    );
  }
  async endpoint(): Promise<Endpoint> {
    const endpoint = (await this.store.read()).endpoint;
    if (!endpoint) throw new Error("LLM_UNCONFIGURED");
    return endpoint;
  }
  private publicEndpoint(endpoint: Endpoint): Omit<Endpoint, "apiKey"> & { apiKeySet: boolean } {
    const { apiKey, ...safe } = endpoint;
    // Even metadata may be user supplied: do not publish a key echoed in a model or prompt.
    const clean = Object.fromEntries(
      Object.entries(safe).map(([key, value]) => [
        key,
        typeof value === "string" && apiKey ? value.split(apiKey).join("[已脱敏]") : value,
      ]),
    );
    return { ...(clean as Omit<Endpoint, "apiKey">), apiKeySet: Boolean(apiKey) };
  }
  async publicState(): Promise<ModelState> {
    const endpoint = (await this.store.read()).endpoint;
    return {
      configured: Boolean(endpoint),
      apiKeySet: false,
      ...(endpoint ? this.publicEndpoint(endpoint) : {}),
      candidates: this.candidates.map((candidate) => {
        return {
          ...this.publicEndpoint(candidate),
          id: candidate.id,
          source: candidate.source,
          label: candidate.label,
        };
      }),
      diagnostics: [...this.diagnostics],
    };
  }
  async discover(): Promise<ModelState> {
    const env = this.options.env ?? process.env,
      home = this.options.home ?? homedir();
    const candidates: Candidate[] = [],
      diagnostics: string[] = [];
    const add = (candidate: Candidate) => {
      try {
        const baseUrl = normalizeUrl(candidate.baseUrl);
        if (!candidate.apiKey || !candidate.model) return;
        candidates.push({ ...candidate, baseUrl });
      } catch {
        diagnostics.push("发现配置中的端点地址无效（已隐藏原值）");
      }
    };
    const anthropic = (
      data: Record<string, unknown>,
      fallback: unknown,
      id: string,
      label: string,
    ) => {
      const token = str(data.ANTHROPIC_AUTH_TOKEN),
        apiKey = token ?? str(data.ANTHROPIC_API_KEY);
      const model =
        str(data.ANTHROPIC_MODEL) ??
        str(data.ANTHROPIC_DEFAULT_SONNET_MODEL) ??
        str(data.ANTHROPIC_DEFAULT_OPUS_MODEL) ??
        str(data.ANTHROPIC_DEFAULT_HAIKU_MODEL) ??
        str(data.ANTHROPIC_SMALL_FAST_MODEL) ??
        str(fallback);
      if (apiKey && model)
        add({
          id,
          label,
          source: "claude-code",
          format: "anthropic-messages",
          baseUrl: str(data.ANTHROPIC_BASE_URL) ?? "https://api.anthropic.com",
          model,
          apiKey,
          auth: token ? "bearer" : "api-key",
        });
    };
    const read = async (file: string): Promise<string | undefined> =>
      this.readConfig(file, diagnostics);
    const claude = await read(path.join(home, ".claude/settings.json"));
    if (claude)
      try {
        const settings = object(JSON.parse(claude));
        anthropic(object(settings.env), settings.model, "claude-code:settings", "Claude Code 配置");
      } catch {
        diagnostics.push("Claude Code 配置格式无效");
      }
    anthropic(env, undefined, "claude-code:env", "Claude Code 环境变量");
    const openaiKey = str(env.OPENAI_API_KEY),
      openaiModel = str(env.OPENAI_MODEL) ?? str(env.OPENAI_DEFAULT_MODEL);
    if (openaiKey && openaiModel)
      add({
        id: "openai:env",
        label: "OpenAI 环境变量",
        source: "openai",
        format: "openai-chat",
        baseUrl: str(env.OPENAI_BASE_URL) ?? str(env.OPENAI_API_BASE) ?? "https://api.openai.com",
        model: openaiModel,
        apiKey: openaiKey,
      });
    await this.discoverCodex(
      await read(path.join(home, ".codex/config.toml")),
      env,
      openaiKey,
      add,
      diagnostics,
    );
    const seen = new Set<string>();
    this.candidates = candidates.filter((candidate) => {
      const key = JSON.stringify([
        candidate.format,
        candidate.baseUrl,
        candidate.model,
        candidate.apiKey,
      ]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    this.diagnostics = diagnostics;
    return this.publicState();
  }
  private async readConfig(file: string, diagnostics: string[]): Promise<string | undefined> {
    try {
      const text = await readFile(file, "utf8");
      if (text.length > 1024 * 1024) throw new Error();
      return text;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
        diagnostics.push("配置文件无法读取或超过大小限制（路径已隐藏）");
      return undefined;
    }
  }
  private async discoverCodex(
    codex: string | undefined,
    env: NodeJS.ProcessEnv,
    openaiKey: string | undefined,
    add: (candidate: Candidate) => void,
    diagnostics: string[],
  ): Promise<void> {
    if (codex)
      try {
        const config = object(parseToml(codex)),
          providers = object(config.model_providers);
        const id = str(config.model_provider) ?? Object.keys(providers)[0];
        const provider = object(id ? providers[id] : undefined);
        const envKey = str(provider.env_key),
          key =
            (envKey ? str(env[envKey]) : undefined) ??
            str(provider.experimental_bearer_token) ??
            openaiKey;
        const model = str(config.model) ?? str(provider.model),
          baseUrl = str(provider.base_url);
        if (key && model && baseUrl)
          add({
            id: "codex:config",
            label: "Codex 配置",
            source: "codex",
            format: provider.wire_api === "chat" ? "openai-chat" : "openai-responses",
            baseUrl,
            model,
            apiKey: key,
          });
      } catch {
        diagnostics.push("Codex TOML 格式无效");
      }
  }
  async save(input: Endpoint): Promise<ModelState> {
    const next = endpointSchema.parse(input);
    next.baseUrl = normalizeUrl(next.baseUrl);
    await this.store.update((state) => {
      state.endpoint = {
        ...next,
        apiKey: next.apiKey === undefined ? state.endpoint?.apiKey : next.apiKey,
      };
    });
    return this.publicState();
  }
  async adopt(id: string): Promise<ModelState> {
    await this.discover();
    const candidate = this.candidates.find((saved) => saved.id === id);
    if (!candidate) throw new Error("LLM_CANDIDATE_NOT_FOUND");
    return this.save(candidate);
  }
  async clear(): Promise<ModelState> {
    await this.store.update((state) => {
      delete state.endpoint;
    });
    return this.publicState();
  }
  async secrets(): Promise<string[]> {
    const key = (await this.store.read()).endpoint?.apiKey;
    return [
      ...new Set(
        [key, ...this.candidates.map((candidate) => candidate.apiKey)].filter(
          (value): value is string => Boolean(value),
        ),
      ),
    ];
  }
}
