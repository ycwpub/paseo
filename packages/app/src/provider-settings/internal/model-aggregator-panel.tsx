/* oxlint-disable complexity, react-perf/jsx-no-new-function-as-prop -- Aggregator overview coordinates host status, target summaries, shared coordination settings, route testing and Agent access. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { router } from "expo-router";
import { SettingsCard } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useHostFeature } from "@/runtime/host-features";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
import {
  MODEL_AGGREGATOR_DEFAULT_PORT,
  MODEL_AGGREGATOR_MAX_DYNAMIC_CONCURRENCY_TIERS,
  type AggregatorMode,
  type AggregatorModelEntry,
  type AggregatorSourceType,
} from "@getpaseo/protocol/model-aggregator";
import {
  exposedModelIdsForDraft,
  formFromStatus,
  buildSavePayload,
  validateForm,
  type AggregatorFormState,
  type AggregatorTargetDraft,
} from "./model-aggregator-form";
import {
  feedbackStyleFor,
  syncAggregatorModelSources,
  useAggregatorHost,
  useAggregatorStyles,
  type ActionFeedback,
} from "./model-aggregator-host";
import { shouldRefreshAggregatorModels } from "./model-aggregator-catalog";
import { ChoiceButton, SourceTypeBadge, StatusBadge, TextField } from "./model-aggregator-controls";
import { ModelAggregatorModeCard } from "./model-aggregator-mode-card";
import { ModelCoordinationPanel } from "./model-coordination-panel";
import { MODEL_LIST_PAGE_SIZE, ModelListPager, paginateModelList } from "./model-list-pagination";
import { ProtocolConversionRuntimePanel } from "./model-conversion-runtime-panel";
import { buildModelAggregatorTargetSettingsRoute } from "@/utils/host-feature-routes";

function matchTypeLabel(matchType: AggregatorTargetDraft["matchType"]): string {
  if (matchType === "prefix") return "前缀";
  if (matchType === "exact") return "精确";
  return "通配";
}

const routeProtocolLabels: Record<string, string> = {
  responses: "Responses",
  chat_completions: "Chat Completions",
  messages: "Messages",
};

function routeTestUrlText(result: {
  finalUrl?: string;
  finalUrls?: Array<{ protocol: string; url: string }>;
}): string {
  if (result.finalUrl) return result.finalUrl;
  if (result.finalUrls?.length) {
    const urls = result.finalUrls
      .map((item) => `${routeProtocolLabels[item.protocol] ?? item.protocol} → ${item.url}`)
      .join("；");
    return `跟随入站协议（${urls}）`;
  }
  return "未知";
}

const modelKnownFields = new Set([
  "id",
  "object",
  "owned_by",
  "targetId",
  "target_id",
  "upstreamId",
  "upstream_id",
  "display_name",
  "model_name",
  "name",
  "context_window",
  "priority",
  "tokens_per_minute",
  "max_concurrency",
  "source_type",
  "wire_apis",
  "supported_reasoning_levels",
]);

function formatModelValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function modelDetailLines(model: AggregatorModelEntry): string[] {
  const raw = model as Record<string, unknown>;
  const targetId = raw.targetId ?? raw.target_id;
  const upstreamId = raw.upstreamId ?? raw.upstream_id;
  const lines: string[] = [];
  const push = (label: string, value: unknown) => {
    if (value === undefined || value === null || value === "") return;
    if (Array.isArray(value) && value.length === 0) return;
    lines.push(`${label}：${formatModelValue(value)}`);
  };
  push("来源目标", targetId);
  push("上游 ID", upstreamId);
  push("归属", raw.owned_by);
  push("展示名", raw.display_name);
  push("模型名", raw.model_name ?? raw.name);
  push("来源类型", raw.source_type);
  push("上下文窗口", raw.context_window);
  push("优先级", raw.priority);
  push("TPM", raw.tokens_per_minute);
  push("最大并发", raw.max_concurrency);
  if (Array.isArray(raw.wire_apis)) push("下游协议", raw.wire_apis.join(" / "));
  if (Array.isArray(raw.supported_reasoning_levels)) {
    const efforts = raw.supported_reasoning_levels
      .map((entry) => {
        if (typeof entry === "string") return entry;
        if (entry && typeof entry === "object") {
          const effort = (entry as { effort?: unknown }).effort;
          return typeof effort === "string" ? effort : undefined;
        }
        return undefined;
      })
      .filter((entry): entry is string => Boolean(entry));
    if (efforts.length) push("推理级别", efforts.join(" / "));
  }
  for (const [key, value] of Object.entries(raw)) {
    if (modelKnownFields.has(key)) continue;
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    push(key, value);
  }
  return lines;
}

function modelMatchesQuery(model: AggregatorModelEntry, needle: string): boolean {
  const raw = model as Record<string, unknown>;
  const candidates = [
    model.id,
    raw.display_name,
    raw.model_name,
    raw.name,
    raw.targetId ?? raw.target_id,
    raw.upstreamId ?? raw.upstream_id,
  ];
  return candidates.some(
    (value) => typeof value === "string" && value.toLocaleLowerCase().includes(needle),
  );
}

function checkGlyph(status: string): string {
  if (status === "pass") return "✓";
  if (status === "warn") return "!";
  return "✗";
}

function DynamicConcurrencyFields({
  form,
  styles,
  patch,
  updateDynamicTier,
  addDynamicTier,
  removeDynamicTier,
}: {
  form: AggregatorFormState;
  styles: ReturnType<typeof useAggregatorStyles>;
  patch: (value: Partial<AggregatorFormState>) => void;
  updateDynamicTier: (
    index: number,
    field: "usageRatePercent" | "concurrency",
    value: string,
  ) => void;
  addDynamicTier: () => void;
  removeDynamicTier: (index: number) => void;
}) {
  return (
    <>
      <View style={styles.spacer} />
      <View style={styles.row}>
        <Text style={styles.label}>启用动态并发度</Text>
        <Switch
          value={form.quotaDynamicConcurrencyEnabled}
          onValueChange={(value) => patch({ quotaDynamicConcurrencyEnabled: value })}
          testID="aggregator-dynamic-toggle"
        />
      </View>
      <Text style={styles.hint}>
        根据模型 token
        使用率分档设置并发令牌：按统计窗口内的使用率分位周期更新档位；一小时内使用率突增到更高档位时立即降档，只降不升。静态任务并发度作为动态并发度上限。
      </Text>
      {form.quotaDynamicConcurrencyEnabled ? (
        <>
          <View style={styles.row}>
            <View style={styles.flex1}>
              <TextField
                label="更新间隔（分钟）"
                value={form.quotaDynamicUpdateIntervalMinutes}
                onChangeText={(value) =>
                  patch({
                    quotaDynamicUpdateIntervalMinutes: value.replace(/[^0-9]/g, ""),
                  })
                }
                keyboardType="numeric"
                testID="aggregator-dynamic-interval"
              />
            </View>
            <View style={styles.flex1}>
              <TextField
                label="统计窗口（分钟）"
                value={form.quotaDynamicWindowMinutes}
                onChangeText={(value) =>
                  patch({ quotaDynamicWindowMinutes: value.replace(/[^0-9]/g, "") })
                }
                keyboardType="numeric"
                testID="aggregator-dynamic-window"
              />
            </View>
            <View style={styles.flex1}>
              <TextField
                label="使用率分位（如 90 表示 P90）"
                value={form.quotaDynamicPercentile}
                onChangeText={(value) =>
                  patch({ quotaDynamicPercentile: value.replace(/[^0-9.]/g, "") })
                }
                keyboardType="numeric"
                testID="aggregator-dynamic-percentile"
              />
            </View>
          </View>
          <Text style={styles.label}>并发档位（使用率上限% → 并发令牌）</Text>
          {form.quotaDynamicTiers.map((tier, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- 档位草稿在编辑期间可能同时为空值。
            <View key={`dynamic-tier-${index}`} style={styles.row}>
              <View style={styles.flex1}>
                <TextField
                  label="使用率上限（%）"
                  value={tier.usageRatePercent}
                  onChangeText={(value) =>
                    updateDynamicTier(index, "usageRatePercent", value.replace(/[^0-9.]/g, ""))
                  }
                  keyboardType="numeric"
                  testID={`aggregator-dynamic-tier-rate-${index}`}
                />
              </View>
              <View style={styles.flex1}>
                <TextField
                  label="并发令牌"
                  value={tier.concurrency}
                  onChangeText={(value) =>
                    updateDynamicTier(index, "concurrency", value.replace(/[^0-9]/g, ""))
                  }
                  keyboardType="numeric"
                  testID={`aggregator-dynamic-tier-concurrency-${index}`}
                />
              </View>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => removeDynamicTier(index)}
                testID={`aggregator-dynamic-remove-tier-${index}`}
              >
                删除
              </Button>
            </View>
          ))}
          {form.quotaDynamicTiers.length < MODEL_AGGREGATOR_MAX_DYNAMIC_CONCURRENCY_TIERS ? (
            <View style={styles.row}>
              <Button
                size="sm"
                variant="outline"
                onPress={addDynamicTier}
                testID="aggregator-dynamic-add-tier"
              >
                新增档位
              </Button>
            </View>
          ) : null}
        </>
      ) : null}
    </>
  );
}

interface PanelProps {
  serverId: string;
}

type ValidationIssue = ReturnType<typeof validateForm>[number];

function TargetSummaryCardRow({
  target,
  index,
  defaultTarget,
  busyTest,
  onOpen,
  onTest,
  onDelete,
  onMakeDefault,
  onToggleEnabled,
}: {
  target: AggregatorTargetDraft;
  index: number;
  defaultTarget: boolean;
  busyTest: boolean;
  onOpen: () => void;
  onTest: () => void;
  onDelete: () => void;
  onMakeDefault: () => void;
  onToggleEnabled: (active: boolean) => void;
}) {
  const styles = useAggregatorStyles();
  const exposed = exposedModelIdsForDraft(target);
  const matchLabel = target.matchPattern
    ? `${matchTypeLabel(target.matchType)} · ${target.matchPattern}`
    : "未配置匹配条件";
  return (
    <View style={styles.block} testID={`agg-target-${index}`}>
      <View style={styles.row}>
        <Text style={styles.cardTitle}>{target.name || target.id}</Text>
        <SourceTypeBadge sourceType={target.sourceType} styles={styles} />
        {defaultTarget ? <StatusBadge ok okText="默认目标" badText="" styles={styles} /> : null}
        <View style={styles.grow} />
        <Button size="sm" variant="default" onPress={onOpen} testID={`agg-open-target-${index}`}>
          配置
        </Button>
        <Button
          size="sm"
          variant="outline"
          loading={busyTest}
          onPress={onTest}
          testID={`agg-test-target-${index}`}
        >
          测试
        </Button>
        <Button size="sm" variant="ghost" onPress={onDelete}>
          删除
        </Button>
      </View>
      <View style={styles.row}>
        <Text style={styles.label}>启用此源</Text>
        <Switch
          value={target.matchEnabled}
          onValueChange={onToggleEnabled}
          testID={`agg-target-enabled-${index}`}
        />
        <Text style={styles.hint}>
          {target.matchEnabled ? "生效中" : "已停用，不参与路由和模型列表"}
        </Text>
      </View>
      <Text style={styles.hint}>Base URL：{target.baseUrl}</Text>
      <Text style={styles.hint}>匹配条件：{matchLabel}</Text>
      <Text style={styles.hint}>
        Wire API：{target.wireApis.join(" / ") || "未配置"} · 模型前缀：
        {target.modelPrefix || "无"} · 模型{" "}
        {target.models.filter((model) => model.endpoint.trim()).length} 个
      </Text>
      <Text style={styles.hint}>
        对外模型：{exposed.length > 0 ? exposed.slice(0, 8).join("、") : "暂无"}
        {exposed.length > 8 ? ` 等 ${exposed.length} 个` : ""}
      </Text>
      {!defaultTarget ? (
        <View style={styles.row}>
          <Button size="sm" variant="ghost" onPress={onMakeDefault}>
            设为默认目标
          </Button>
        </View>
      ) : null}
    </View>
  );
}

export function ModelAggregatorConfigPanel({ serverId }: PanelProps) {
  const enabled = useHostFeature(serverId, "modelAggregator");
  const host = useAggregatorHost(serverId, enabled);
  const daemonConfig = useDaemonConfig(serverId);
  const styles = useAggregatorStyles();
  const [form, setForm] = useState<AggregatorFormState | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const [showLogs, setShowLogs] = useState(false);
  const [testModel, setTestModel] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);
  const [modelQuery, setModelQuery] = useState("");
  const [modelPage, setModelPage] = useState(0);
  const [modeDraft, setModeDraft] = useState<AggregatorMode>("local");
  const [keyFeedback, setKeyFeedback] = useState<string | null>(null);

  const handleModelQuery = useCallback((value: string) => {
    setModelQuery(value);
    setModelPage(0);
  }, []);

  useEffect(() => {
    if (host.status && !form) setForm(formFromStatus(host.status));
  }, [host.status, form]);

  const savedMode = host.status
    ? (host.status.mode ?? host.status.config?.mode ?? "local")
    : undefined;
  useEffect(() => {
    if (savedMode) setModeDraft(savedMode);
  }, [savedMode]);

  const catalogSignature = useMemo(() => {
    const targets = host.status?.config?.targets;
    return targets ? JSON.stringify(targets) : null;
  }, [host.status?.config?.targets]);
  const catalogSignatureRef = useRef<string | null>(null);
  const hostAct = host.act;
  const hostHealthy = host.status?.health === true;

  useEffect(() => {
    if (
      !shouldRefreshAggregatorModels(
        enabled,
        hostHealthy,
        catalogSignature,
        catalogSignatureRef.current,
      )
    ) {
      return;
    }
    catalogSignatureRef.current = catalogSignature;
    void hostAct({ type: "listModels" }, "listModels");
  }, [catalogSignature, enabled, hostAct, hostHealthy]);

  const patch = useCallback((patchValue: Partial<AggregatorFormState>) => {
    setForm((current) => (current ? { ...current, ...patchValue } : current));
  }, []);

  const updateDynamicTier = useCallback(
    (index: number, field: "usageRatePercent" | "concurrency", value: string) => {
      setForm((current) =>
        current
          ? {
              ...current,
              quotaDynamicTiers: current.quotaDynamicTiers.map((tier, tierIndex) =>
                tierIndex === index ? { ...tier, [field]: value } : tier,
              ),
            }
          : current,
      );
    },
    [],
  );

  const addDynamicTier = useCallback(() => {
    setForm((current) =>
      current && current.quotaDynamicTiers.length < MODEL_AGGREGATOR_MAX_DYNAMIC_CONCURRENCY_TIERS
        ? {
            ...current,
            quotaDynamicTiers: [
              ...current.quotaDynamicTiers,
              { usageRatePercent: "", concurrency: "" },
            ],
          }
        : current,
    );
  }, []);

  const removeDynamicTier = useCallback((index: number) => {
    setForm((current) =>
      current
        ? {
            ...current,
            quotaDynamicTiers: current.quotaDynamicTiers.filter(
              (_tier, tierIndex) => tierIndex !== index,
            ),
          }
        : current,
    );
  }, []);

  const setTargetEnabled = useCallback((id: string, active: boolean) => {
    setForm((current) =>
      current
        ? {
            ...current,
            targets: current.targets.map((target) =>
              target.id === id ? { ...target, matchEnabled: active } : target,
            ),
          }
        : current,
    );
  }, []);

  const removeTarget = useCallback((id: string) => {
    setForm((current) =>
      current
        ? {
            ...current,
            targets: current.targets.filter((target) => target.id !== id),
            defaultTargetId: current.defaultTargetId === id ? "" : current.defaultTargetId,
          }
        : current,
    );
  }, []);

  const addTarget = useCallback(
    (sourceType: AggregatorSourceType) => {
      router.push(buildModelAggregatorTargetSettingsRoute(serverId, "new", sourceType));
    },
    [serverId],
  );

  const handleSave = useCallback(
    async (installAfterSave: boolean) => {
      if (!form) return;
      const issues: ValidationIssue[] = validateForm(form);
      if (issues.length > 0) {
        setFeedback({ tone: "error", text: issues[0]?.message ?? "配置校验未通过。" });
        return;
      }
      const { config, secrets } = buildSavePayload(form);
      const response = await host.act(
        installAfterSave ? { type: "install", config, secrets } : { type: "save", config, secrets },
        installAfterSave ? "install" : "save",
      );
      if (response.ok) {
        const saved = response.status?.config ?? config;
        let sourceSynced = false;
        try {
          const baseUrl = `http://${saved.host.trim() || "127.0.0.1"}:${
            saved.port || MODEL_AGGREGATOR_DEFAULT_PORT
          }`;
          sourceSynced = await syncAggregatorModelSources(daemonConfig, { baseUrl });
        } catch {
          sourceSynced = false;
        }
        setFeedback({
          tone: "success",
          text: `${installAfterSave ? "已保存并安装/重启聚合服务。" : "配置已保存。"}${
            sourceSynced ? "已同步 Paseo 模型源地址。" : ""
          }`,
        });
        if (response.status) setForm(formFromStatus(response.status));
      } else {
        setFeedback({ tone: "error", text: response.error ?? "保存失败。" });
      }
    },
    [daemonConfig, form, host],
  );

  const handleLifecycle = useCallback(
    async (type: "install" | "start" | "stop" | "restart") => {
      const response = await host.act({ type }, type);
      if (response.ok) {
        setFeedback({ tone: "success", text: `操作 ${type} 已完成。` });
        if (response.status) setForm(formFromStatus(response.status));
      } else {
        setFeedback({ tone: "error", text: response.error ?? "操作失败。" });
      }
    },
    [host],
  );

  const handleImportExisting = useCallback(async () => {
    const response = await host.act({ type: "importExisting" }, "import");
    if (response.ok) {
      setFeedback({ tone: "success", text: "已导入现有聚合配置。" });
      if (response.status) setForm(formFromStatus(response.status));
    } else {
      setFeedback({ tone: "error", text: response.error ?? "导入失败。" });
    }
  }, [host]);

  const handleImportApiProviders = useCallback(async () => {
    const response = await host.act({ type: "importApiProviders" }, "importApi");
    if (response.ok) {
      const summary = response.status?.apiImport;
      setFeedback({
        tone: "success",
        text: summary
          ? `已导入 API 模型提供方：${summary.targetCount} 个目标、${summary.modelCount} 个模型。`
          : "已导入 API 模型提供方。",
      });
      if (response.status) setForm(formFromStatus(response.status));
    } else {
      setFeedback({ tone: "error", text: response.error ?? "导入 API 模型提供方失败。" });
    }
  }, [host]);

  const handleTestTarget = useCallback(
    async (targetId: string) => {
      const response = await host.act({ type: "testTarget", targetId }, `testTarget:${targetId}`);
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
    },
    [host],
  );

  const handleTestRoute = useCallback(async () => {
    if (!testModel.trim()) return;
    const response = await host.act({ type: "testRoute", model: testModel.trim() }, "testRoute");
    if (response.ok && response.status?.routeTest) {
      const result = response.status.routeTest;
      if (result.matched) {
        setTestResult(
          `命中 ${result.targetName ?? result.targetId ?? ""}${
            result.routeName ? ` · ${result.routeName}` : ""
          }，上游模型 ${result.upstreamModel ?? result.model}，最终 URL ${routeTestUrlText(result)}`,
        );
      } else {
        setTestResult(result.error ?? "没有命中任何路由。");
      }
    } else {
      setTestResult(response.error ?? "路由测试失败。");
    }
  }, [host, testModel]);

  const handleListModels = useCallback(async () => {
    const response = await host.act({ type: "listModels" }, "listModels");
    if (response.ok) {
      const conflicts = response.status?.modelConflicts ?? [];
      setFeedback({
        tone: conflicts.length > 0 ? "error" : "success",
        text:
          conflicts.length > 0
            ? `已拉取聚合模型列表（${response.status?.models?.length ?? 0} 个），但检测到 ${conflicts.length} 个重名模型；请为下游目标配置不同的模型前缀。`
            : `已拉取聚合模型列表（${response.status?.models?.length ?? 0} 个）。`,
      });
    } else {
      setFeedback({ tone: "error", text: response.error ?? "拉取模型列表失败。" });
    }
  }, [host]);

  const handleCopyLocalKey = useCallback(async () => {
    setKeyFeedback(null);
    const response = await host.act({ type: "localKey" }, "localKey");
    const key = response.status?.localKey;
    if (!response.ok || !key) {
      setKeyFeedback(response.error ?? "读取模型聚合代理密钥失败。");
      return;
    }
    try {
      await copyToClipboard(key);
      setKeyFeedback("已复制模型聚合代理密钥，可粘贴到其他主机的远端密钥字段。");
    } catch (cause) {
      setKeyFeedback(cause instanceof Error ? cause.message : String(cause));
    }
  }, [host]);

  const status = host.status;
  const running = !!status?.running;
  const installed = !!status?.installed;
  const healthy = !!status?.health;
  const listenUrl = form
    ? `http://${form.host.trim() || "127.0.0.1"}:${form.port.trim() || "8791"}/v1`
    : "";
  const checkList = status?.checks ?? [];
  const models = status?.models;
  const modelList = models ?? [];
  const conflicts = status?.modelConflicts ?? [];
  const formIssues = useMemo(() => (form ? validateForm(form) : []), [form]);
  const {
    pageCount: modelPageCount,
    currentPage: currentModelPage,
    visible: visibleModels,
    matchedCount: matchedModelCount,
  } = paginateModelList(modelList, modelQuery, modelMatchesQuery, modelPage);
  const previousModelPage = () => setModelPage(Math.max(0, currentModelPage - 1));
  const nextModelPage = () => setModelPage(Math.min(modelPageCount - 1, currentModelPage + 1));

  const remoteMode = modeDraft === "remote";
  if (!enabled) return null;

  return (
    <ScrollView testID="model-aggregator-panel" style={styles.grow}>
      <View style={styles.grow}>
        {!remoteMode ? (
          <SettingsCard>
            <View style={styles.row}>
              <Text style={styles.cardTitle}>模型聚合代理</Text>
              <StatusBadge ok={running} okText="运行中" badText="未运行" styles={styles} />
              <StatusBadge ok={installed} okText="已安装服务" badText="未安装" styles={styles} />
              {running ? (
                <StatusBadge
                  ok={healthy}
                  okText="健康检查通过"
                  badText="健康检查失败"
                  styles={styles}
                />
              ) : null}
            </View>
            <Text style={styles.hint}>
              代理入口：{listenUrl || "—"} · 上游使用 Ferry / 方舟 / 自定义三方源模型名请求该地址。
            </Text>
            {status?.pid ? (
              <Text style={styles.hint}>
                进程 PID：{status.pid}
                {status.nodePath ? ` · Node：${status.nodePath}` : ""}
              </Text>
            ) : null}
            {checkList.length > 0 ? (
              <View style={styles.checksWrap}>
                {checkList.slice(0, 6).map((check) => (
                  <Text key={check.id} style={styles.hint}>
                    {checkGlyph(check.status)} {check.label}：{check.message}
                  </Text>
                ))}
              </View>
            ) : null}
            <View style={styles.spacer} />
            <View style={styles.row}>
              <Button
                size="sm"
                variant="secondary"
                loading={host.busyKey === "save"}
                onPress={() => void handleSave(false)}
                testID="aggregator-save"
              >
                保存配置
              </Button>
              <Button
                size="sm"
                variant="default"
                loading={host.busyKey === "install"}
                onPress={() => void handleSave(true)}
                testID="aggregator-install"
              >
                保存并安装/重启
              </Button>
              <Button
                size="sm"
                variant="outline"
                loading={host.busyKey === "install"}
                onPress={() => void handleLifecycle("install")}
              >
                安装并启动
              </Button>
              <Button
                size="sm"
                variant="outline"
                loading={host.busyKey === "start"}
                onPress={() => void handleLifecycle("start")}
              >
                启动
              </Button>
              <Button
                size="sm"
                variant="outline"
                loading={host.busyKey === "stop"}
                onPress={() => void handleLifecycle("stop")}
              >
                停止
              </Button>
              <Button
                size="sm"
                variant="outline"
                loading={host.busyKey === "restart"}
                onPress={() => void handleLifecycle("restart")}
              >
                重启
              </Button>
              <Button size="sm" variant="ghost" onPress={() => setShowLogs((value) => !value)}>
                {showLogs ? "收起日志" : "查看日志"}
              </Button>
              <Button size="sm" variant="ghost" onPress={() => void handleImportExisting()}>
                导入现有配置
              </Button>
              <Button size="sm" variant="ghost" onPress={() => void handleImportApiProviders()}>
                导入 API 模型提供方
              </Button>
            </View>
            {feedback ? (
              <Text style={[styles.feedback, feedbackStyleFor(feedback.tone, styles)]}>
                {feedback.text}
              </Text>
            ) : null}
            {showLogs ? (
              <View style={styles.logBox}>
                <Text style={styles.mono}>{status?.logs ?? status?.error ?? "暂无日志。"}</Text>
              </View>
            ) : null}
          </SettingsCard>
        ) : null}

        <ModelAggregatorModeCard
          host={host}
          serverId={serverId}
          title={remoteMode ? "模型聚合代理" : "模型聚合代理接入方式"}
          onModeChange={setModeDraft}
        />

        {!remoteMode && form ? (
          <>
            <SettingsCard>
              <Text style={styles.cardTitle}>监听与默认配置</Text>
              <View style={styles.row}>
                <View style={styles.flex1}>
                  <TextField
                    label="名称"
                    value={form.name}
                    onChangeText={(value) => patch({ name: value })}
                  />
                </View>
                <View style={styles.flex1}>
                  <TextField
                    label="监听地址"
                    value={form.host}
                    onChangeText={(value) => patch({ host: value })}
                    placeholder="127.0.0.1"
                  />
                </View>
                <View style={styles.flex1}>
                  <TextField
                    label="监听端口"
                    value={form.port}
                    onChangeText={(value) => patch({ port: value.replace(/[^0-9]/g, "") })}
                    keyboardType="numeric"
                    testID="aggregator-port"
                  />
                </View>
              </View>
              <View style={styles.row}>
                <Text style={styles.label}>开机自启</Text>
                <Switch
                  value={form.autostart}
                  onValueChange={(value) => patch({ autostart: value })}
                />
                <Text style={styles.label}>默认目标</Text>
                <ChoiceButton
                  active={!form.defaultTargetId}
                  onPress={() => patch({ defaultTargetId: "" })}
                >
                  无
                </ChoiceButton>
                {form.targets.map((target) => (
                  <ChoiceButton
                    key={target.id}
                    active={form.defaultTargetId === target.id}
                    onPress={() => patch({ defaultTargetId: target.id })}
                  >
                    {target.name || target.id}
                  </ChoiceButton>
                ))}
              </View>
              <Text style={styles.hint}>
                匹配条件已移到各转发目标中配置；下方「转发目标」列表中每个目标都有独立的三级配置页面。
              </Text>
            </SettingsCard>

            <SettingsCard>
              <Text style={styles.cardTitle}>转发目标</Text>
              <Text style={styles.hint}>
                每个下游源都是一个独立转发目标：Ferry 源自带 ferry
                前缀模型列表，方舟源手动接入模型并使用统一的 ark 前缀，自定义三方源可对接任意 OpenAI
                / Anthropic 兼容网关并自行配置模型前缀；上游使用聚合代理返回的模型名发起请求。
              </Text>
              <View style={styles.row}>
                <Button
                  size="sm"
                  variant="outline"
                  onPress={() => addTarget("ferry")}
                  testID="agg-add-ferry-target"
                >
                  新增 Ferry 源
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onPress={() => addTarget("ark")}
                  testID="agg-add-ark-target"
                >
                  新增方舟源
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onPress={() => addTarget("custom")}
                  testID="agg-add-custom-target"
                >
                  新增自定义三方源
                </Button>
              </View>
              <View style={styles.spacer} />
              {form.targets.length === 0 ? (
                <Text style={styles.hint}>
                  还没有转发目标，请先新增 Ferry 源、方舟源或自定义三方源。
                </Text>
              ) : null}
              {form.targets.map((target, index) => (
                <TargetSummaryCardRow
                  key={target.id}
                  target={target}
                  index={index}
                  defaultTarget={form.defaultTargetId === target.id}
                  busyTest={host.busyKey === `testTarget:${target.id}`}
                  onOpen={() =>
                    router.push(buildModelAggregatorTargetSettingsRoute(serverId, target.id))
                  }
                  onTest={() => void handleTestTarget(target.id)}
                  onDelete={() => removeTarget(target.id)}
                  onMakeDefault={() => patch({ defaultTargetId: target.id })}
                  onToggleEnabled={(active) => setTargetEnabled(target.id, active)}
                />
              ))}
            </SettingsCard>

            <SettingsCard>
              <Text style={styles.cardTitle}>额度与并发</Text>
              <View style={styles.row}>
                <Text style={styles.label}>启用模型额度</Text>
                <Switch
                  value={form.quotaEnabled}
                  onValueChange={(value) => patch({ quotaEnabled: value })}
                />
                <Text style={styles.label}>启用任务并发度</Text>
                <Switch
                  value={form.quotaConcurrencyEnabled}
                  onValueChange={(value) => patch({ quotaConcurrencyEnabled: value })}
                  testID="aggregator-concurrency-enabled"
                />
              </View>
              <View style={styles.row}>
                <View style={styles.flex1}>
                  <TextField
                    label="等待上限（毫秒）"
                    value={form.quotaMaxWaitMs}
                    onChangeText={(value) =>
                      patch({ quotaMaxWaitMs: value.replace(/[^0-9]/g, "") })
                    }
                    keyboardType="numeric"
                  />
                </View>
                <View style={styles.flex1}>
                  <TextField
                    label="安全系数"
                    value={form.quotaSafetyRatio}
                    onChangeText={(value) => patch({ quotaSafetyRatio: value })}
                  />
                </View>
                <View style={styles.flex1}>
                  <TextField
                    label="输出预留 token"
                    value={form.quotaOutputReserveTokens}
                    onChangeText={(value) =>
                      patch({ quotaOutputReserveTokens: value.replace(/[^0-9]/g, "") })
                    }
                    keyboardType="numeric"
                  />
                </View>
              </View>
              <Text style={styles.hint}>
                每个模型可在目标三级页面中单独设置每分钟 token
                数、任务并发度和推理级别；这里配置全局额度策略与兜底。共享协调服务在下方「统一模型协调服务」中配置。
              </Text>
              <DynamicConcurrencyFields
                form={form}
                styles={styles}
                patch={patch}
                updateDynamicTier={updateDynamicTier}
                addDynamicTier={addDynamicTier}
                removeDynamicTier={removeDynamicTier}
              />
            </SettingsCard>

            <ModelCoordinationPanel serverId={serverId} />

            <SettingsCard>
              <Text style={styles.cardTitle}>路由测试</Text>
              <View style={styles.row}>
                <View style={styles.flex2}>
                  <TextField
                    label="输入上游请求的模型名"
                    value={testModel}
                    onChangeText={setTestModel}
                    placeholder="ferry-xxx、ark-xxx 或自定义前缀"
                    testID="aggregator-test-model"
                  />
                </View>
                <Button
                  size="sm"
                  variant="outline"
                  onPress={() => void handleTestRoute()}
                  testID="aggregator-test-route"
                >
                  测试匹配
                </Button>
              </View>
              {testResult ? (
                <Text style={styles.hint} testID="aggregator-test-result">
                  {testResult}
                </Text>
              ) : null}
            </SettingsCard>

            <SettingsCard>
              <View style={styles.row}>
                <Text style={styles.cardTitle}>聚合模型列表</Text>
                <View style={styles.grow} />
                <Button
                  size="sm"
                  variant="outline"
                  loading={host.busyKey === "listModels"}
                  onPress={() => void handleListModels()}
                >
                  拉取列表
                </Button>
              </View>
              <Text style={styles.hint}>
                调用聚合代理 /v1/models，汇总 Ferry / 方舟 /
                自定义三方源等下游模型并按每个目标的模型前缀与重命名规则输出。
              </Text>
              {conflicts.length > 0 ? (
                <View testID="aggregator-model-conflicts">
                  {conflicts.slice(0, 6).map((conflict) => (
                    <Text key={conflict.model} style={styles.issue}>
                      • 模型「{conflict.model}」同时来自目标 {conflict.targetIds.join("、")}
                      ，请为这些下游源配置不同的模型前缀。
                    </Text>
                  ))}
                </View>
              ) : null}
              {modelList.length > 0 ? (
                <View style={styles.checksWrap}>
                  <TextField
                    label="搜索模型"
                    value={modelQuery}
                    onChangeText={handleModelQuery}
                    placeholder="按模型 ID、展示名、模型名、来源目标或上游 ID 搜索"
                    testID="aggregator-model-search"
                  />
                  <Text style={styles.hint} testID="aggregator-model-summary">
                    {modelQuery.trim()
                      ? `共 ${modelList.length} 个模型，匹配 ${matchedModelCount} 个（每页 ${MODEL_LIST_PAGE_SIZE} 条）。`
                      : `共 ${modelList.length} 个模型，展示全部模型与字段（每页 ${MODEL_LIST_PAGE_SIZE} 条）。`}
                  </Text>
                  {visibleModels.length === 0 ? (
                    <Text style={styles.hint} testID="aggregator-model-search-empty">
                      没有匹配的模型。
                    </Text>
                  ) : null}
                  {visibleModels.map((model) => {
                    const details = modelDetailLines(model);
                    return (
                      <View
                        key={`${model.id}-${model.targetId ?? model.target_id ?? ""}`}
                        style={styles.block}
                      >
                        <Text style={styles.mono}>{model.id}</Text>
                        {details.map((line) => (
                          <Text key={line} style={styles.hint}>
                            {line}
                          </Text>
                        ))}
                      </View>
                    );
                  })}
                  <ModelListPager
                    currentPage={currentModelPage}
                    pageCount={modelPageCount}
                    onPrevious={previousModelPage}
                    onNext={nextModelPage}
                    styles={styles}
                    testIDPrefix="aggregator-model-pager"
                  />
                </View>
              ) : (
                <Text style={styles.hint}>
                  {models
                    ? "当前没有模型；请检查 Ferry 模型列表地址、方舟手动模型配置、自定义三方源的模型列表或手动模型，或点击「拉取列表」。"
                    : "尚未拉取模型列表。"}
                </Text>
              )}
            </SettingsCard>

            {formIssues.length > 0 ? (
              <SettingsCard>
                <Text style={styles.cardTitle}>待处理配置问题</Text>
                {formIssues.slice(0, 6).map((issue) => (
                  <Text key={`${issue.field}-${issue.message}`} style={styles.issue}>
                    • {issue.message}
                  </Text>
                ))}
              </SettingsCard>
            ) : null}

            <SettingsCard>
              <Text style={styles.cardTitle}>模型聚合代理密钥</Text>
              <Text style={styles.hint}>
                用于其他主机接入本机模型聚合代理，以及 /model/control 协调接口鉴权。由 Paseo
                自动生成，不在状态中回显；可复制后粘贴到其他主机的「远端密钥」字段。
              </Text>
              <View style={styles.row}>
                <Text
                  style={status?.accessKeyConfigured ? styles.feedbackOk : styles.hint}
                  testID="aggregator-access-key-status"
                >
                  {status?.accessKeyConfigured
                    ? "模型聚合代理密钥已生成（不回显）。"
                    : "保存配置或启动模型聚合代理时，Paseo 会自动生成模型聚合代理密钥。"}
                </Text>
                <View style={styles.grow} />
                <Button
                  size="sm"
                  variant="outline"
                  loading={host.busyKey === "localKey"}
                  onPress={() => void handleCopyLocalKey()}
                  testID="aggregator-copy-local-key"
                >
                  复制聚合代理密钥
                </Button>
              </View>
              {keyFeedback ? (
                <Text style={styles.hint} testID="aggregator-local-key-feedback">
                  {keyFeedback}
                </Text>
              ) : null}
            </SettingsCard>
            <ProtocolConversionRuntimePanel host={host} />
          </>
        ) : null}
        {!remoteMode && !form ? (
          <SettingsCard>
            <Text style={styles.hint}>{host.loadError ?? "正在读取模型聚合代理状态…"}</Text>
          </SettingsCard>
        ) : null}
        <View style={styles.spacer} />
      </View>
    </ScrollView>
  );
}
