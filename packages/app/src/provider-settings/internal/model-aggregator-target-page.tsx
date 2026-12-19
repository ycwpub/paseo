/* oxlint-disable complexity, react-perf/jsx-no-new-function-as-prop -- The target detail page coordinates its draft fields, model rows, match condition, target actions and Agent access. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { SettingsCard, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useHostFeature } from "@/runtime/host-features";
import type {
  AggregatorMatch,
  AggregatorModelEntry,
  AggregatorSourceType,
} from "@getpaseo/protocol/model-aggregator";
import type { AggregatorWireApi } from "@getpaseo/protocol/model-aggregator-endpoint";
import {
  buildSavePayload,
  createEmptyModel,
  createEmptyTarget,
  exposedModelIdsForDraft,
  formFromStatus,
  validateForm,
  validateTargetExtras,
  type AggregatorFormState,
  type AggregatorTargetDraft,
  type AggregatorTargetModelDraft,
} from "./model-aggregator-form";
import {
  feedbackStyleFor,
  useAggregatorHost,
  useAggregatorStyles,
  type ActionFeedback,
} from "./model-aggregator-host";
import { ChoiceButton, StatusBadge, TextField } from "./model-aggregator-controls";
import {
  buildModelAggregatorSettingsRoute,
  buildModelAggregatorTargetSettingsRoute,
} from "@/utils/host-feature-routes";

export interface ModelAggregatorTargetPageProps {
  serverId: string;
  targetId: string;
  newSourceType?: AggregatorSourceType;
}

interface PulledFerryModelRecord extends AggregatorModelEntry {
  target_id?: string;
  targetId?: string;
  upstream_id?: string;
  upstreamId?: string;
  model_name?: string;
  context_window?: number;
  supported_reasoning_levels?: Array<{ effort?: string } | string>;
  upstream_listed?: boolean;
}

interface PulledFerryModel {
  model: AggregatorTargetModelDraft;
  listedUpstream: boolean;
}

function mergePulledFerryModels(
  draft: AggregatorTargetDraft,
  entries: AggregatorModelEntry[],
): {
  next: AggregatorTargetModelDraft[];
  added: number;
  removed: number;
  upstreamCatalogAvailable: boolean;
} {
  const prefix = draft.modelPrefix.trim();
  const pulled: PulledFerryModel[] = [];
  const pulledByEndpoint = new Map<string, PulledFerryModel>();
  let upstreamCatalogAvailable = false;

  for (const raw of entries) {
    const record = raw as PulledFerryModelRecord;
    const owner = record.targetId ?? record.target_id;
    if (owner && owner !== draft.id) continue;
    const excluded = prefix && raw.id.startsWith(prefix) ? raw.id.slice(prefix.length) : raw.id;
    const endpoint = record.upstreamId ?? record.upstream_id ?? excluded;
    if (!endpoint) continue;
    const listedUpstream = record.upstream_listed === true;
    if (listedUpstream) upstreamCatalogAvailable = true;
    const existingPulled = pulledByEndpoint.get(endpoint);
    if (existingPulled) {
      if (listedUpstream) existingPulled.listedUpstream = true;
      continue;
    }
    const reasoning = Array.isArray(record.supported_reasoning_levels)
      ? record.supported_reasoning_levels
          .map((item) => (typeof item === "string" ? item : item?.effort))
          .filter((item): item is string => Boolean(item))
          .join(", ")
      : "";
    const contextWindow =
      typeof record.context_window === "number" && record.context_window > 0
        ? String(record.context_window)
        : "";
    const pulledModel: PulledFerryModel = {
      listedUpstream,
      model: {
        ...createEmptyModel(),
        endpoint,
        modelName: record.model_name ?? "",
        displayName: raw.display_name ?? "",
        contextWindow,
        reasoningEfforts: reasoning,
      },
    };
    pulledByEndpoint.set(endpoint, pulledModel);
    pulled.push(pulledModel);
  }

  const liveEndpoints = new Set(
    pulled.filter((item) => item.listedUpstream).map((item) => item.model.endpoint),
  );
  // Without live upstream markers (older runner or unreachable Ferry catalog), keep the
  // configured list untouched and only append models that are not present yet.
  const kept = upstreamCatalogAvailable
    ? draft.models.filter((model) => liveEndpoints.has(model.endpoint.trim()))
    : draft.models;
  const removed = upstreamCatalogAvailable
    ? draft.models.filter((model) => {
        const endpoint = model.endpoint.trim();
        return endpoint.length > 0 && !liveEndpoints.has(endpoint);
      }).length
    : 0;
  const keptEndpoints = new Set(kept.map((model) => model.endpoint.trim()));
  const next = [...kept];
  let added = 0;
  for (const item of pulled) {
    if (upstreamCatalogAvailable && !item.listedUpstream) continue;
    if (keptEndpoints.has(item.model.endpoint)) continue;
    next.push(item.model);
    keptEndpoints.add(item.model.endpoint);
    added += 1;
  }
  return { next, added, removed, upstreamCatalogAvailable };
}

function patchActiveTargetForm(
  current: AggregatorFormState | null,
  activeTargetId: string,
  updateModels: (models: AggregatorTargetModelDraft[]) => AggregatorTargetModelDraft[],
): AggregatorFormState | null {
  if (!current) return current;
  return {
    ...current,
    targets: current.targets.map((item) =>
      item.id === activeTargetId ? { ...item, models: updateModels(item.models) } : item,
    ),
  };
}

function updateModelAtIndex(
  models: AggregatorTargetModelDraft[],
  index: number,
  patchValue: Partial<AggregatorTargetModelDraft>,
): AggregatorTargetModelDraft[] {
  return models.map((model, modelIndex) =>
    modelIndex === index ? { ...model, ...patchValue } : model,
  );
}

function removeModelAtIndex(
  models: AggregatorTargetModelDraft[],
  index: number,
): AggregatorTargetModelDraft[] {
  return models.filter((_, modelIndex) => modelIndex !== index);
}

export function ModelAggregatorTargetPage({
  serverId,
  targetId,
  newSourceType,
}: ModelAggregatorTargetPageProps) {
  const enabled = useHostFeature(serverId, "modelAggregator");
  const host = useAggregatorHost(serverId, enabled);
  const styles = useAggregatorStyles();
  const [form, setForm] = useState<AggregatorFormState | null>(null);
  const [activeTargetId, setActiveTargetId] = useState<string | null>(
    targetId === "new" ? null : targetId,
  );
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const initializedRef = useRef(false);

  useEffect(() => {
    if (initializedRef.current || !host.status) return;
    const base = formFromStatus(host.status);
    if (targetId === "new") {
      const takenIds = new Set(base.targets.map((item) => item.id));
      const sourceType: AggregatorSourceType = newSourceType ?? "ark";
      let id: string = sourceType;
      while (takenIds.has(id)) id = `${sourceType}-${Math.random().toString(36).slice(2, 6)}`;
      const draft = createEmptyTarget(sourceType, id);
      if (sourceType === "ark") {
        draft.name = "方舟源";
        draft.modelPrefix = "ark-";
        draft.matchPattern = "ark-";
      } else {
        draft.name = "Ferry 源";
        draft.matchPattern = "ferry-";
      }
      setForm({ ...base, targets: [...base.targets, draft] });
      setActiveTargetId(id);
    } else {
      setForm(base);
      setActiveTargetId(targetId);
    }
    initializedRef.current = true;
  }, [host.status, targetId, newSourceType]);

  const target = useMemo(() => {
    if (!form || !activeTargetId) return null;
    return form.targets.find((item) => item.id === activeTargetId) ?? null;
  }, [form, activeTargetId]);

  const patchTarget = useCallback(
    (patchValue: Partial<AggregatorTargetDraft>) => {
      if (!activeTargetId) return;
      setForm((current) =>
        current
          ? {
              ...current,
              targets: current.targets.map((item) =>
                item.id === activeTargetId ? { ...item, ...patchValue } : item,
              ),
            }
          : current,
      );
    },
    [activeTargetId],
  );

  const patchModel = useCallback(
    (index: number, patchValue: Partial<AggregatorTargetModelDraft>) => {
      if (!activeTargetId) return;
      setForm((current) =>
        patchActiveTargetForm(current, activeTargetId, (models) =>
          updateModelAtIndex(models, index, patchValue),
        ),
      );
    },
    [activeTargetId],
  );

  const addModel = useCallback(() => {
    if (!activeTargetId) return;
    setForm((current) =>
      patchActiveTargetForm(current, activeTargetId, (models) => [...models, createEmptyModel()]),
    );
  }, [activeTargetId]);

  const removeModel = useCallback(
    (index: number) => {
      if (!activeTargetId) return;
      setForm((current) =>
        patchActiveTargetForm(current, activeTargetId, (models) =>
          removeModelAtIndex(models, index),
        ),
      );
    },
    [activeTargetId],
  );

  const handleSave = useCallback(async () => {
    if (!form || !target || !activeTargetId) return;
    const issues = validateForm(form);
    if (issues.length > 0) {
      setFeedback({ tone: "error", text: issues[0]?.message ?? "配置校验未通过。" });
      return;
    }
    const { config, secrets } = buildSavePayload(form);
    const response = await host.act({ type: "save", config, secrets }, "save");
    if (response.ok) {
      setFeedback({ tone: "success", text: "转发目标配置已保存。" });
      if (targetId === "new") {
        router.replace(buildModelAggregatorTargetSettingsRoute(serverId, activeTargetId));
      } else if (response.status?.config) {
        const refreshed = formFromStatus(response.status);
        setForm(refreshed);
      }
    } else {
      setFeedback({ tone: "error", text: response.error ?? "保存失败。" });
    }
  }, [activeTargetId, form, host, serverId, target, targetId]);

  const handleTest = useCallback(async () => {
    if (!target) return;
    const issues = validateTargetExtras(target);
    if (issues.length > 0) {
      setFeedback({ tone: "error", text: issues[0]?.message ?? "目标配置校验未通过。" });
      return;
    }
    const response = await host.act({ type: "testTarget", targetId: target.id }, "testTarget");
    if (response.ok && response.status?.targetTest) {
      const result = response.status.targetTest;
      setFeedback({
        tone: result.ok ? "success" : "error",
        text: result.ok
          ? `目标连通性测试成功（HTTP ${result.status ?? "?"}，${result.ms ?? 0} ms）。`
          : `目标连通性测试失败：${result.error ?? `HTTP ${result.status ?? "?"}`}`,
      });
    } else {
      setFeedback({ tone: "error", text: response.error ?? "目标测试失败。" });
    }
  }, [host, target]);

  const handlePullFerryModels = useCallback(async () => {
    if (!target || target.sourceType !== "ferry") return;
    const response = await host.act({ type: "listModels" }, "listModels");
    if (!response.ok) {
      setFeedback({
        tone: "error",
        text:
          response.error ??
          "拉取模型列表失败；请确认配置已保存、聚合服务已启动且 Ferry 模型列表可访问。",
      });
      return;
    }
    const { next, added, removed, upstreamCatalogAvailable } = mergePulledFerryModels(
      target,
      response.status?.models ?? [],
    );
    setForm((current) =>
      current
        ? {
            ...current,
            targets: current.targets.map((item) =>
              item.id === target.id ? { ...item, models: next } : item,
            ),
          }
        : current,
    );
    const changes: string[] = [];
    if (added > 0) changes.push(`新增 ${added} 个`);
    if (removed > 0) changes.push(`移除 ${removed} 个过期模型`);
    let text = "未发现新的 Ferry 模型；请确认已保存目标配置并启动聚合服务。";
    if (changes.length > 0) {
      text = `已同步 Ferry 模型列表：${changes.join("，")}。`;
    } else if (upstreamCatalogAvailable) {
      text = "Ferry 模型列表已是最新，没有新增或过期模型。";
    }
    setFeedback({
      tone: changes.length > 0 ? "success" : "info",
      text,
    });
  }, [host, target]);

  const handleDelete = useCallback(async () => {
    if (!form || !activeTargetId) return;
    if (form.targets.length <= 1) {
      setFeedback({ tone: "error", text: "至少保留一个转发目标。" });
      return;
    }
    const nextForm: AggregatorFormState = {
      ...form,
      targets: form.targets.filter((item) => item.id !== activeTargetId),
      defaultTargetId: form.defaultTargetId === activeTargetId ? "" : form.defaultTargetId,
    };
    const { config, secrets } = buildSavePayload(nextForm);
    const response = await host.act({ type: "save", config, secrets }, "deleteTarget");
    if (response.ok) {
      router.dismissTo(buildModelAggregatorSettingsRoute(serverId));
    } else {
      setFeedback({ tone: "error", text: response.error ?? "删除目标失败。" });
    }
  }, [activeTargetId, form, host, serverId]);

  const toggleWireApi = useCallback(
    (protocol: AggregatorWireApi) => {
      if (!target) return;
      const current = target.wireApis;
      const next = current.includes(protocol)
        ? current.filter((item) => item !== protocol)
        : [...current, protocol];
      patchTarget({ wireApis: next });
    },
    [patchTarget, target],
  );
  const handleWireResponses = useCallback(() => toggleWireApi("responses"), [toggleWireApi]);
  const handleWireChat = useCallback(() => toggleWireApi("chat_completions"), [toggleWireApi]);
  const handleWireMessages = useCallback(() => toggleWireApi("messages"), [toggleWireApi]);
  const pickFerry = useCallback(() => {
    patchTarget({
      sourceType: "ferry",
      baseUrl: target?.sourceType === "ferry" ? target.baseUrl : "http://127.0.0.1:8790/v1",
      modelsUrl: "",
      modelPrefix: target?.sourceType === "ferry" ? target.modelPrefix : "",
      matchPattern: target?.sourceType === "ferry" ? target.matchPattern : "ferry-",
    });
  }, [patchTarget, target]);
  const pickArk = useCallback(() => {
    patchTarget({
      sourceType: "ark",
      baseUrl:
        target?.sourceType === "ark" ? target.baseUrl : "https://ark-cn-beijing.bytedance.net/api",
      modelsUrl: "",
      modelPrefix: target?.sourceType === "ark" ? target.modelPrefix : "ark-",
      matchPattern: target?.sourceType === "ark" ? target.matchPattern : "ark-",
    });
  }, [patchTarget, target]);
  const pickMatchExact = useCallback(
    () => patchTarget({ matchType: "exact" as AggregatorMatch }),
    [patchTarget],
  );
  const pickMatchPrefix = useCallback(
    () => patchTarget({ matchType: "prefix" as AggregatorMatch }),
    [patchTarget],
  );
  const pickMatchWildcard = useCallback(
    () => patchTarget({ matchType: "wildcard" as AggregatorMatch }),
    [patchTarget],
  );

  if (!host.status && !form) {
    return (
      <SettingsSection title="转发目标配置">
        <SettingsCard>
          <Text style={styles.hint}>{host.loadError ?? "正在读取模型聚合代理状态…"}</Text>
        </SettingsCard>
      </SettingsSection>
    );
  }

  if (!form || !target) {
    return (
      <SettingsSection title="转发目标配置">
        <SettingsCard>
          <Text style={styles.issue}>未找到转发目标「{targetId}」；它可能已被删除。</Text>
        </SettingsCard>
      </SettingsSection>
    );
  }

  const isNew = targetId === "new";
  const exposedIds = exposedModelIdsForDraft(target);

  return (
    <SettingsSection title={isNew ? "新增转发目标" : `转发目标 · ${target.name || target.id}`}>
      <SettingsCard>
        <View style={styles.row}>
          <Text style={styles.cardTitle}>基础配置</Text>
          <View style={styles.grow} />
          <StatusBadge
            ok={target.sourceType === "ferry"}
            okText="Ferry 源"
            badText="方舟源"
            styles={styles}
          />
        </View>
        <TextField
          label="名称"
          value={target.name}
          onChangeText={(value) => patchTarget({ name: value })}
          placeholder="如 Ferry 本机网关 / 团队方舟"
          testID="agg-target-name"
        />
        <View style={styles.field}>
          <Text style={styles.label}>模型来源类型</Text>
          <View style={styles.row}>
            <ChoiceButton
              active={target.sourceType === "ferry"}
              onPress={pickFerry}
              testID="agg-source-ferry"
            >
              Ferry 源
            </ChoiceButton>
            <ChoiceButton
              active={target.sourceType === "ark"}
              onPress={pickArk}
              testID="agg-source-ark"
            >
              方舟源
            </ChoiceButton>
          </View>
          <Text style={styles.hint}>
            {target.sourceType === "ferry"
              ? "Ferry 源提供模型列表接口，聚合代理会按 Ferry 源的协议后缀转发并自动汇总模型列表。"
              : "方舟源没有模型列表接口，需要手动接入模型；方舟模型会使用统一前缀对外暴露。"}
          </Text>
        </View>
        <TextField
          label="Base URL"
          value={target.baseUrl}
          onChangeText={(value) => patchTarget({ baseUrl: value })}
          placeholder={
            target.sourceType === "ark"
              ? "https://ark-cn-beijing.bytedance.net/api"
              : "http://127.0.0.1:8790/v1"
          }
          testID="agg-target-base-url"
        />
        <Text style={styles.hint}>
          {target.sourceType === "ark"
            ? "方舟 Base URL 填写公共前缀（如 .../api），不要包含 /v3；聚合代理会按 Wire API 协议自动拼接 /v3/responses、/v3/chat/completions 或 /compatible/v1/messages。"
            : "Ferry Base URL 填写公共前缀（如 http://127.0.0.1:8790/v1）；聚合代理会按协议拼接 /responses、/chat/completions 或 /messages。"}
        </Text>
        <View style={styles.field}>
          <Text style={styles.label}>下游支持协议数组（Wire API）</Text>
          <View style={styles.row}>
            <ChoiceButton
              active={target.wireApis.includes("responses")}
              onPress={handleWireResponses}
              testID="agg-wire-responses"
            >
              Responses
            </ChoiceButton>
            <ChoiceButton
              active={target.wireApis.includes("chat_completions")}
              onPress={handleWireChat}
              testID="agg-wire-chat"
            >
              Chat Completions
            </ChoiceButton>
            <ChoiceButton
              active={target.wireApis.includes("messages")}
              onPress={handleWireMessages}
              testID="agg-wire-messages"
            >
              Messages
            </ChoiceButton>
          </View>
          <Text style={styles.hint}>
            可多选下游原生支持的协议；聚合代理按上游入站协议直接透传，不在数组内的协议会返回「协议不支持」。
            新目标默认支持三种协议，未配置的历史目标缺省按 Responses 归一化。
          </Text>
          <Text style={styles.hint}>
            Ferry 与方舟使用统一的 Wire API 映射：Responses → /responses 或 /v3/responses；Chat
            Completions → /chat/completions 或 /v3/chat/completions；Messages → /messages 或
            /compatible/v1/messages。
          </Text>
        </View>
      </SettingsCard>

      <SettingsCard>
        <Text style={styles.cardTitle}>匹配条件</Text>
        <Text style={styles.hint}>
          上游使用聚合代理返回的模型名发起请求；聚合代理根据这里的匹配条件把模型路由到当前目标。
          Ferry 源可配置 ferry 前缀，方舟源可配置统一 ark
          前缀。匹配条件已归属于转发目标，不再单独维护路由规则。
        </Text>
        <Text style={styles.hint}>启用/停用此源的开关位于转发目标列表。</Text>
        <View style={styles.spacer} />
        <View style={styles.field}>
          <Text style={styles.label}>匹配方式</Text>
          <View style={styles.row}>
            <ChoiceButton active={target.matchType === "prefix"} onPress={pickMatchPrefix}>
              前缀匹配
            </ChoiceButton>
            <ChoiceButton active={target.matchType === "exact"} onPress={pickMatchExact}>
              精确匹配
            </ChoiceButton>
            <ChoiceButton active={target.matchType === "wildcard"} onPress={pickMatchWildcard}>
              通配匹配
            </ChoiceButton>
          </View>
        </View>
        <TextField
          label="匹配条件（模型名前缀/通配）"
          value={target.matchPattern}
          onChangeText={(value) => patchTarget({ matchPattern: value })}
          placeholder={target.sourceType === "ark" ? "ark-" : "ferry-"}
          testID="agg-target-match-pattern"
        />
        <TextField
          label="优先级（数字越大越优先）"
          value={target.matchPriority}
          onChangeText={(value) => patchTarget({ matchPriority: value.replace(/[^0-9-]/g, "") })}
          keyboardType="numeric"
        />
        <TextField
          label="模型前缀（对外模型名 = 前缀 + 模型/重命名）"
          value={target.modelPrefix}
          onChangeText={(value) => patchTarget({ modelPrefix: value })}
          placeholder={target.sourceType === "ark" ? "ark-" : "可空，如 ferry-"}
          testID="agg-target-prefix"
        />
        <TextField
          label="模型重命名（可空，每行 upstream=exposed）"
          value={target.renamesText}
          onChangeText={(value) => patchTarget({ renamesText: value })}
          multiline
          placeholder="ep-2026-xxx=ark-main"
          testID="agg-target-renames"
        />
        <Text style={styles.hint}>
          聚合代理返回给上游的模型名会带上前缀：
          {target.sourceType === "ark" ? " ark-..." : " ferry-..."}
          ；上游需使用该模型名请求聚合代理。当前对外模型预览：
          {exposedIds.length > 0 ? ` ${exposedIds.join("、")}` : " 暂无（请先添加模型）"}
        </Text>
        <TextField
          label="兜底每分钟 token 数（可选，未配置单模型额度时生效）"
          value={target.quotaTpm}
          onChangeText={(value) => patchTarget({ quotaTpm: value.replace(/[^0-9]/g, "") })}
          placeholder="如 120000"
          testID="agg-target-quota-tpm"
        />
        <TextField
          label="兜底任务并发度（可选，未配置单模型并发度时生效）"
          value={target.quotaMaxConcurrency}
          onChangeText={(value) =>
            patchTarget({ quotaMaxConcurrency: value.replace(/[^0-9]/g, "") })
          }
          placeholder="如 4"
          testID="agg-target-quota-concurrency"
        />
      </SettingsCard>

      <SettingsCard>
        <Text style={styles.cardTitle}>认证配置</Text>
        <View style={styles.field}>
          <Text style={styles.label}>认证方式</Text>
          <View style={styles.row}>
            <ChoiceButton
              active={target.authKind === "none"}
              onPress={() => patchTarget({ authKind: "none" })}
            >
              无
            </ChoiceButton>
            <ChoiceButton
              active={target.authKind === "bearer"}
              onPress={() => patchTarget({ authKind: "bearer" })}
            >
              Bearer
            </ChoiceButton>
            <ChoiceButton
              active={target.authKind === "header"}
              onPress={() => patchTarget({ authKind: "header" })}
            >
              自定义头
            </ChoiceButton>
          </View>
        </View>
        {target.authKind === "header" ? (
          <>
            <TextField
              label="请求头名称"
              value={target.headerName}
              onChangeText={(value) => patchTarget({ headerName: value })}
              placeholder="X-Api-Key"
            />
            <TextField
              label="值前缀（可空）"
              value={target.valuePrefix}
              onChangeText={(value) => patchTarget({ valuePrefix: value })}
            />
          </>
        ) : null}
        {target.authKind !== "none" ? (
          <>
            <TextField
              label="密钥环境变量（可空）"
              value={target.envKey}
              onChangeText={(value) => patchTarget({ envKey: value })}
              placeholder="如 ARK_API_KEY"
            />
            <TextField
              label={target.secretConfigured ? "密钥（留空保持不变）" : "密钥（可空）"}
              value={target.secretInput}
              onChangeText={(value) => patchTarget({ secretInput: value })}
              secure
            />
            <Text style={styles.hint}>
              {target.secretConfigured
                ? "已配置认证；填写环境变量名或输入新密钥可覆盖。"
                : "不填环境变量时，密钥仅写入本机 0600 私有快照。"}
            </Text>
          </>
        ) : null}
      </SettingsCard>

      <SettingsCard>
        <View style={styles.row}>
          <Text style={styles.cardTitle}>
            模型配置{target.sourceType === "ferry" ? "（Ferry 模型列表）" : "（方舟手动接入）"}
          </Text>
          <View style={styles.grow} />
          {target.sourceType === "ferry" ? (
            <Button
              size="sm"
              variant="outline"
              loading={host.busyKey === "listModels"}
              onPress={handlePullFerryModels}
              testID="agg-pull-ferry-models"
            >
              拉取模型列表
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onPress={addModel} testID="agg-add-model">
            添加模型
          </Button>
        </View>
        <Text style={styles.hint}>
          {target.sourceType === "ferry"
            ? "Ferry 源提供模型列表接口，保存配置并启动聚合服务后可点击「拉取模型列表」同步（统一使用 codex 身份模型 ID）：自动移除过期模型、追加新模型，仍存在的模型保留手动配置；手动添加但不在上游列表中的模型会在下次同步时移除。模型 ID 如 ferry-gpt-6-2-astra-ap。"
            : "方舟源不提供模型列表接口，请点击「添加模型」手动接入：填写 Endpoint 接入点、模型名称（API 返回）、展示名、上下文窗口 token 数（可选），并按需设置每分钟 token 数、任务并发度与推理级别。"}
        </Text>
        {target.models.length === 0 ? (
          <Text style={styles.hint}>
            {target.sourceType === "ark"
              ? "还没有接入方舟模型；请点击「添加模型」。"
              : "还没有模型配置；可拉取 Ferry 模型列表或手动添加。"}
          </Text>
        ) : null}
        {target.models.map((model, index) => (
          <View
            style={styles.block}
            // oxlint-disable-next-line react/no-array-index-key -- Draft rows can temporarily share empty endpoints while being edited.
            key={`${index}-${model.endpoint}`}
            testID={`agg-model-${index}`}
          >
            <View style={styles.row}>
              <Text style={styles.cardTitle}>模型 {index + 1}</Text>
              <View style={styles.grow} />
              <Button size="sm" variant="ghost" onPress={() => removeModel(index)}>
                删除
              </Button>
            </View>
            <View style={styles.row}>
              <View style={styles.flex1}>
                <TextField
                  label={
                    target.sourceType === "ferry" ? "模型 ID（Ferry 上游）" : "Endpoint 接入点"
                  }
                  value={model.endpoint}
                  onChangeText={(value) => patchModel(index, { endpoint: value })}
                  placeholder={
                    target.sourceType === "ferry" ? "如 ferry-gpt-6-2-astra-ap" : "ep-2026..."
                  }
                  testID={`agg-model-endpoint-${index}`}
                />
              </View>
              <View style={styles.flex1}>
                <TextField
                  label="模型名称（API 返回）"
                  value={model.modelName}
                  onChangeText={(value) => patchModel(index, { modelName: value })}
                  placeholder="如 deepseek-v4-1-flash"
                />
              </View>
            </View>
            <View style={styles.row}>
              <View style={styles.flex1}>
                <TextField
                  label="展示名"
                  value={model.displayName}
                  onChangeText={(value) => patchModel(index, { displayName: value })}
                  placeholder="如 DeepSeek V4.1 Flash"
                />
              </View>
              <View style={styles.flex1}>
                <TextField
                  label="上下文窗口 token 数（可选）"
                  value={model.contextWindow}
                  onChangeText={(value) =>
                    patchModel(index, { contextWindow: value.replace(/[^0-9]/g, "") })
                  }
                  placeholder="如 200000"
                  keyboardType="numeric"
                />
              </View>
            </View>
            <View style={styles.row}>
              <View style={styles.flex1}>
                <TextField
                  label="每分钟 token 数（可选）"
                  value={model.tokensPerMinute}
                  onChangeText={(value) =>
                    patchModel(index, { tokensPerMinute: value.replace(/[^0-9]/g, "") })
                  }
                  placeholder="留空表示不限"
                  keyboardType="numeric"
                />
              </View>
              <View style={styles.flex1}>
                <TextField
                  label="任务并发度（可选）"
                  value={model.maxConcurrency}
                  onChangeText={(value) =>
                    patchModel(index, { maxConcurrency: value.replace(/[^0-9]/g, "") })
                  }
                  placeholder="留空表示不限"
                  keyboardType="numeric"
                />
              </View>
            </View>
            <TextField
              label="推理级别（可选，逗号分隔，如 low, medium, high）"
              value={model.reasoningEfforts}
              onChangeText={(value) => patchModel(index, { reasoningEfforts: value })}
              placeholder="low, medium, high"
            />
            <TextField
              label="模型列表优先级（默认 100，数值越大越靠前）"
              value={model.priority}
              onChangeText={(value) => patchModel(index, { priority: value })}
              placeholder="100"
              testID={`agg-model-priority-${index}`}
            />
          </View>
        ))}
      </SettingsCard>

      <SettingsCard>
        <Text style={styles.cardTitle}>目标操作</Text>
        <View style={styles.row}>
          <Button
            size="sm"
            variant="default"
            loading={host.busyKey === "save"}
            onPress={handleSave}
            testID="agg-target-save"
          >
            保存目标配置
          </Button>
          <Button
            size="sm"
            variant="outline"
            loading={host.busyKey === "testTarget"}
            onPress={handleTest}
            testID="agg-target-test"
          >
            测试连通性
          </Button>
          {!isNew ? (
            <Button size="sm" variant="ghost" onPress={handleDelete}>
              删除目标
            </Button>
          ) : null}
        </View>
        {feedback ? (
          <Text style={[styles.feedback, feedbackStyleFor(feedback.tone, styles)]}>
            {feedback.text}
          </Text>
        ) : null}
        <Text style={styles.hint}>
          保存后如需让新配置生效，可回到「模型聚合代理」页面执行安装/重启；Agent
          接入在聚合代理整体配置页统一生成。
        </Text>
      </SettingsCard>
    </SettingsSection>
  );
}
