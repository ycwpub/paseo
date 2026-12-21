import type { Logger } from "pino";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import type { AgentManager } from "../agent-manager.js";
import { ensureUnarchivedAgentLoaded } from "../agent-loading.js";
import type { AgentStorage } from "../agent-storage.js";
import type { ModelSourceService } from "./service.js";

export interface ModelSourcesRpcDeps {
  emit(msg: SessionOutboundMessage): void;
  getService(): ModelSourceService | null;
  staleModelIds?(provider: string, sourceModelIds: ReadonlySet<string>): string[];
  pruneStaleModels?(
    provider: string,
    sourceModelIds: ReadonlySet<string>,
  ): Promise<{ removed: string[] }>;
}

function healthySourceModelIds(service: ModelSourceService, provider: string): Set<string> | null {
  const statuses = service.getStatus().filter((status) => status.provider === provider);
  if (statuses.length === 0) return null;
  if (statuses.some((status) => !status.ok || status.modelCount === 0)) return null;
  const sourceModelIds = new Set(
    (service.getModelsByProvider()[provider] ?? []).map((model) => model.id),
  );
  return sourceModelIds.size > 0 ? sourceModelIds : null;
}

export interface ModelSourceAgentRewriteResult {
  rewritten: Array<{ agentId: string; from: string; to: string }>;
  skippedArchived: number;
  errors: Array<{ agentId: string; error: string }>;
}

export async function handleModelSourcesStatusRequest(
  deps: ModelSourcesRpcDeps,
  msg: Extract<SessionInboundMessage, { type: "provider.model_sources.status.request" }>,
): Promise<void> {
  try {
    const service = deps.getService();
    deps.emit({
      type: "provider.model_sources.status.response",
      payload: {
        requestId: msg.requestId,
        sources: service?.getStatus() ?? [],
        error: null,
      },
    });
  } catch (error) {
    deps.emit({
      type: "provider.model_sources.status.response",
      payload: {
        requestId: msg.requestId,
        sources: [],
        error: error instanceof Error ? error.message : String(error),
      },
    });
  }
}

export async function handleModelSourcesSyncRequest(
  deps: ModelSourcesRpcDeps,
  msg: Extract<SessionInboundMessage, { type: "provider.model_sources.sync.request" }>,
): Promise<void> {
  try {
    const service = deps.getService();
    if (!service) throw new Error("Model sources are not enabled on this daemon");
    const reports = await service.sync({ provider: msg.provider, sourceId: msg.sourceId });
    const sourceModelIds = msg.provider ? healthySourceModelIds(service, msg.provider) : null;
    const staleModels =
      msg.provider && sourceModelIds && deps.staleModelIds
        ? deps.staleModelIds(msg.provider, sourceModelIds)
        : undefined;
    deps.emit({
      type: "provider.model_sources.sync.response",
      payload: {
        requestId: msg.requestId,
        reports,
        sources: service.getStatus(),
        error: null,
        ...(staleModels !== undefined ? { staleModels } : {}),
      },
    });
  } catch (error) {
    deps.emit({
      type: "provider.model_sources.sync.response",
      payload: {
        requestId: msg.requestId,
        reports: [],
        sources: deps.getService()?.getStatus() ?? [],
        error: error instanceof Error ? error.message : String(error),
      },
    });
  }
}

export async function handleModelSourcesPruneRequest(
  deps: ModelSourcesRpcDeps,
  msg: Extract<SessionInboundMessage, { type: "provider.model_sources.prune.request" }>,
): Promise<void> {
  try {
    const service = deps.getService();
    if (!service) throw new Error("Model sources are not enabled on this daemon");
    if (!deps.pruneStaleModels) throw new Error("Host does not support pruning stale models");
    const statuses = service.getStatus().filter((status) => status.provider === msg.provider);
    if (statuses.length === 0) throw new Error("该 Provider 没有启用的模型源");
    if (statuses.some((status) => !status.ok || status.modelCount === 0)) {
      throw new Error("模型源未全部同步成功或没有可用模型，已取消删除旧模型");
    }
    const sourceModelIds = healthySourceModelIds(service, msg.provider);
    if (!sourceModelIds) throw new Error("模型源未全部同步成功或没有可用模型，已取消删除旧模型");
    const result = await deps.pruneStaleModels(msg.provider, sourceModelIds);
    deps.emit({
      type: "provider.model_sources.prune.response",
      payload: {
        requestId: msg.requestId,
        removed: result.removed,
        error: null,
      },
    });
  } catch (error) {
    deps.emit({
      type: "provider.model_sources.prune.response",
      payload: {
        requestId: msg.requestId,
        removed: [],
        error: error instanceof Error ? error.message : String(error),
      },
    });
  }
}

export async function handleModelSourcesRewriteAgentsRequest(
  deps: ModelSourcesRpcDeps,
  rewriteAgents: (input: {
    provider: string;
    aliases: Record<string, string>;
  }) => Promise<ModelSourceAgentRewriteResult>,
  msg: Extract<SessionInboundMessage, { type: "provider.model_sources.rewrite_agents.request" }>,
): Promise<void> {
  try {
    const result = await rewriteAgents({
      provider: msg.provider,
      aliases: msg.aliases,
    });
    deps.emit({
      type: "provider.model_sources.rewrite_agents.response",
      payload: {
        requestId: msg.requestId,
        ...result,
        error: null,
      },
    });
  } catch (error) {
    deps.emit({
      type: "provider.model_sources.rewrite_agents.response",
      payload: {
        requestId: msg.requestId,
        rewritten: [],
        skippedArchived: 0,
        errors: [],
        error: error instanceof Error ? error.message : String(error),
      },
    });
  }
}

export async function rewriteAgentsForModelAliases(input: {
  provider: string;
  aliases: Record<string, string>;
  agentStorage: AgentStorage;
  agentManager: AgentManager;
  logger: Logger;
}): Promise<ModelSourceAgentRewriteResult> {
  const { provider, aliases, agentStorage, agentManager, logger } = input;
  const rewritten: ModelSourceAgentRewriteResult["rewritten"] = [];
  const errors: ModelSourceAgentRewriteResult["errors"] = [];
  let skippedArchived = 0;
  const records = await agentStorage.listAll();
  for (const record of records) {
    if (record.provider !== provider) continue;
    const current = record.config?.model;
    if (!current || !Object.hasOwn(aliases, current)) continue;
    const target = aliases[current];
    if (!target || target === current) continue;
    if (record.archivedAt) {
      skippedArchived += 1;
      continue;
    }
    try {
      await agentManager.assertSettingsMutationAllowedDuringSwitch(record.id, {
        expectedProvider: provider,
      });
      await ensureUnarchivedAgentLoaded(record.id, {
        agentManager,
        agentStorage,
        logger,
      });
      await agentManager.setAgentModel(record.id, target, {
        expectedProvider: provider,
      });
      rewritten.push({ agentId: record.id, from: current, to: target });
    } catch (error) {
      errors.push({
        agentId: record.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { rewritten, skippedArchived, errors };
}
