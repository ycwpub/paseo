import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import type { AgentModelDefinition } from "@getpaseo/protocol/agent-types";
import {
  MODEL_API_DEFAULT_DEADLINE_MS,
  MODEL_API_DEFAULT_MAX_BODY_BYTES,
  MODEL_API_DEFAULT_MAX_CONCURRENCY,
  MODEL_API_DEFAULT_PROVIDER,
  MODEL_API_PROVIDER_IDS,
  type ModelApiConfigView,
  type ModelApiEditableConfig,
  type ModelApiInvocationView,
  type ModelApiStatusView,
} from "@getpaseo/protocol/model-api/model-api-messages";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import {
  SelectField,
  type SelectFieldDisplay,
  type SelectFieldOption,
} from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { filterSelectableModels } from "@/provider-selection/model-catalog";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  MODEL_API_PROVIDER_LABELS,
  MODEL_API_STATUS_LABELS,
  formatModelApiBytes,
  formatModelApiTimestamp,
} from "./model-api-model";
import { useModelApi } from "./use-model-api";

interface GrantDraft {
  id: string;
  alias: string;
  model: string;
}

interface Draft {
  enabled: boolean;
  provider: string;
  grants: GrantDraft[];
  maxBodyBytes: string;
  maxConcurrency: string;
  defaultDeadlineMs: string;
}

let nextGrantKey = 0;

function createGrant(alias = "", model = ""): GrantDraft {
  nextGrantKey += 1;
  return { id: `grant-${nextGrantKey}`, alias, model };
}

function emptyDraft(): Draft {
  return {
    enabled: false,
    provider: MODEL_API_DEFAULT_PROVIDER,
    grants: [createGrant()],
    maxBodyBytes: String(MODEL_API_DEFAULT_MAX_BODY_BYTES),
    maxConcurrency: String(MODEL_API_DEFAULT_MAX_CONCURRENCY),
    defaultDeadlineMs: String(MODEL_API_DEFAULT_DEADLINE_MS),
  };
}

function draftFromConfig(config: ModelApiConfigView): Draft {
  return {
    enabled: config.enabled,
    provider: config.provider,
    grants: config.grants.map((grant) => createGrant(grant.alias, grant.model)),
    maxBodyBytes: String(config.maxBodyBytes),
    maxConcurrency: String(config.maxConcurrency),
    defaultDeadlineMs: String(config.defaultDeadlineMs),
  };
}

function parseDraft(draft: Draft): { config?: ModelApiEditableConfig; error?: string } {
  const maxBodyBytes = Number.parseInt(draft.maxBodyBytes, 10);
  const maxConcurrency = Number.parseInt(draft.maxConcurrency, 10);
  const defaultDeadlineMs = Number.parseInt(draft.defaultDeadlineMs, 10);
  if (!Number.isFinite(maxBodyBytes) || maxBodyBytes <= 0)
    return { error: "请求体上限必须为正整数" };
  if (!Number.isFinite(maxConcurrency) || maxConcurrency <= 0)
    return { error: "最大并发必须为正整数" };
  if (!Number.isFinite(defaultDeadlineMs) || defaultDeadlineMs <= 0)
    return { error: "默认超时必须为正整数" };
  const grants = draft.grants
    .map((grant) => ({ alias: grant.alias.trim(), model: grant.model.trim() }))
    .filter((grant) => grant.alias || grant.model);
  if (grants.length === 0) return { error: "至少需要一个 Agent 别名授权" };
  const aliases = new Set<string>();
  for (const grant of grants) {
    if (!grant.alias || !grant.model) return { error: "Agent 别名和本机模型 ID 都需要填写" };
    if (aliases.has(grant.alias)) return { error: `Agent 别名重复：${grant.alias}` };
    aliases.add(grant.alias);
  }
  if (!MODEL_API_PROVIDER_IDS.includes(draft.provider as never)) {
    return { error: `不支持的 Provider：${draft.provider}` };
  }
  return {
    config: {
      enabled: draft.enabled,
      provider: draft.provider,
      grants,
      maxBodyBytes,
      maxConcurrency,
      defaultDeadlineMs,
    },
  };
}

function generateToken(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `paseo-${uuid}`;
  return `paseo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function effectiveStatusLabel(config: ModelApiConfigView | null, statusEnabled: boolean): string {
  if (!config) return "尚未配置";
  return statusEnabled ? "已开启" : "未开启";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const styles = {
  card: { padding: 16, gap: 12 },
  row: {
    flexDirection: "row" as const,
    gap: 8,
    alignItems: "center" as const,
    flexWrap: "wrap" as const,
  },
  grantRow: {
    flexDirection: "row" as const,
    gap: 8,
    alignItems: "flex-end" as const,
  },
  grow: { flex: 1, minWidth: 140 },
  hint: { fontSize: 12, opacity: 0.7, lineHeight: 18 },
  mutedText: { padding: 16 },
  mutedHint: { padding: 16, fontSize: 12, opacity: 0.7, lineHeight: 18 },
  error: { fontSize: 12, color: "#d33" },
  ok: { fontSize: 12, color: "#1a7f37" },
  title: { fontSize: 15, fontWeight: "600" as const },
  mono: { fontFamily: "ui-monospace, Menlo, monospace", fontSize: 12 },
} as const;

function InvocationList({ invocations }: { invocations: ModelApiInvocationView[] }) {
  return (
    <SettingsSection title="调用列表" testID="model-api-invocations">
      <SettingsCard>
        {invocations.length === 0 ? (
          <Text style={styles.mutedHint}>暂无调用记录</Text>
        ) : (
          invocations.map((invocation) => (
            <SettingsRow
              key={invocation.id}
              label={`${invocation.model} · ${MODEL_API_STATUS_LABELS[invocation.status]}`}
              hint={`创建 ${formatModelApiTimestamp(invocation.createdAt)} · 截止 ${formatModelApiTimestamp(invocation.deadlineAt)}${
                invocation.error ? ` · 错误: ${invocation.error}` : ""
              }`}
              testID={`model-api-invocation-${invocation.id}`}
            />
          ))
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

function StatusCard({
  config,
  configError,
  configLoading,
  configReady,
  draftEnabled,
  saving,
  statusEnabled,
  statusView,
  onToggle,
}: {
  config: ModelApiConfigView | null;
  configError: unknown;
  configLoading: boolean;
  configReady: boolean;
  draftEnabled: boolean;
  saving: boolean;
  statusEnabled: boolean;
  statusView: ModelApiStatusView | null;
  onToggle: (enabled: boolean) => void;
}) {
  const status = effectiveStatusLabel(config, statusEnabled);
  const tokenHint = config ? ` · Token ${config.clientTokenSet ? "已设置" : "未设置"}` : "";
  const providerHint = statusView ? ` · Provider ${statusView.provider}` : "";
  return (
    <SettingsSection title="对外提供 Agent 能力" testID="model-api-config">
      <SettingsCard>
        <View style={styles.card}>
          <SettingsRow
            label="开启对外 Agent 能力"
            hint="开启后本机其他程序可通过 loopback Agent API（兼容 Chat Completions）调用本机 Agent 能力；无需环境变量，保存后即时生效。"
          >
            <Switch
              value={draftEnabled}
              onValueChange={onToggle}
              disabled={saving}
              accessibilityLabel="开启对外 Agent 能力"
              testID="model-api-enabled"
            />
          </SettingsRow>
          <Text style={styles.hint} testID="model-api-effective-status">
            当前状态：{status}
            {providerHint}
            {tokenHint}
          </Text>
          {config && !config.providerSupported ? (
            <Text style={styles.error}>
              当前 Provider 不支持独立零工具推理，请选择受支持的 Provider。
            </Text>
          ) : null}
          {configError ? <Text style={styles.error}>{errorMessage(configError)}</Text> : null}
          {configLoading && !configReady ? <Text style={styles.hint}>正在加载配置…</Text> : null}
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}

function buildModelOptions(
  models: readonly AgentModelDefinition[],
  currentModel: string,
): SelectFieldOption<string>[] {
  const options: SelectFieldOption<string>[] = models.map((model) => ({
    id: model.id,
    value: model.id,
    label: model.label,
    description: model.description ?? model.id,
  }));
  if (currentModel.trim() && !options.some((option) => option.value === currentModel)) {
    options.push({
      id: currentModel,
      value: currentModel,
      label: currentModel,
      description: "当前已配置模型",
    });
  }
  return options;
}

function GrantRow({
  grant,
  index,
  saving,
  providerModels,
  modelsLoading,
  onPatchGrant,
  onRemoveGrant,
}: {
  grant: GrantDraft;
  index: number;
  saving: boolean;
  providerModels: readonly AgentModelDefinition[];
  modelsLoading: boolean;
  onPatchGrant: (id: string, value: Partial<GrantDraft>) => void;
  onRemoveGrant: (id: string) => void;
}) {
  const changeAlias = useCallback(
    (value: string) => onPatchGrant(grant.id, { alias: value }),
    [grant.id, onPatchGrant],
  );
  const changeModel = useCallback(
    (value: string) => onPatchGrant(grant.id, { model: value }),
    [grant.id, onPatchGrant],
  );
  const remove = useCallback(() => onRemoveGrant(grant.id), [grant.id, onRemoveGrant]);
  const modelOptions = useMemo(
    () => buildModelOptions(providerModels, grant.model),
    [grant.model, providerModels],
  );
  const modelDisplay = useMemo<SelectFieldDisplay | null>(() => {
    if (!grant.model) return null;
    const selected = modelOptions.find((option) => option.value === grant.model);
    return selected
      ? { label: selected.label, description: selected.description }
      : { label: grant.model };
  }, [grant.model, modelOptions]);
  return (
    <View style={styles.grantRow}>
      <View style={styles.grow}>
        <Field label={`Agent 别名 ${index + 1}`}>
          <FormTextInput
            value={grant.alias}
            onChangeText={changeAlias}
            editable={!saving}
            placeholder="例如 chat"
            autoCapitalize="none"
            testID={`model-api-grant-alias-${index}`}
          />
        </Field>
      </View>
      <View style={styles.grow}>
        <Field label="本机 Agent 模型 ID">
          <SelectField
            value={grant.model}
            selectedDisplay={modelDisplay}
            options={modelOptions}
            onChange={changeModel}
            disabled={saving}
            loading={modelsLoading}
            placeholder="选择模型"
            title="本机 Agent 模型 ID"
            label="本机 Agent 模型 ID"
            emptyText="该 Agent 暂无可用模型"
            field={false}
            testID={`model-api-grant-model-${index}`}
          />
        </Field>
      </View>
      <Button
        variant="ghost"
        onPress={remove}
        disabled={saving}
        testID={`model-api-grant-remove-${index}`}
      >
        移除
      </Button>
    </View>
  );
}

function BasicConfigSection({
  config,
  draft,
  token,
  saving,
  error,
  feedback,
  isRefreshing,
  providerOptions,
  providerDisplay,
  providerModels,
  modelsLoading,
  onDraftChange,
  onProviderChange,
  onTokenChange,
  onGenerateToken,
  onAddGrant,
  onPatchGrant,
  onRemoveGrant,
  onSave,
  onRefresh,
}: {
  config: ModelApiConfigView | null;
  draft: Draft;
  token: string;
  saving: boolean;
  error: string | null;
  feedback: string | null;
  isRefreshing: boolean;
  providerOptions: { id: string; value: string; label: string }[];
  providerDisplay: { label: string };
  providerModels: readonly AgentModelDefinition[];
  modelsLoading: boolean;
  onDraftChange: (value: Partial<Draft>) => void;
  onProviderChange: (value: string) => void;
  onTokenChange: (value: string) => void;
  onGenerateToken: () => void;
  onAddGrant: () => void;
  onPatchGrant: (id: string, value: Partial<GrantDraft>) => void;
  onRemoveGrant: (id: string) => void;
  onSave: () => void;
  onRefresh: () => void;
}) {
  const changeMaxBodyBytes = useCallback(
    (value: string) => onDraftChange({ maxBodyBytes: value }),
    [onDraftChange],
  );
  const changeMaxConcurrency = useCallback(
    (value: string) => onDraftChange({ maxConcurrency: value }),
    [onDraftChange],
  );
  const changeDeadline = useCallback(
    (value: string) => onDraftChange({ defaultDeadlineMs: value }),
    [onDraftChange],
  );
  const tokenHint = config?.clientTokenSet
    ? "已设置；留空表示保持不变，填写或生成将覆盖现有 Token。"
    : "调用方需在 Authorization: Bearer 中携带此 Token。";
  const tokenPlaceholder = config?.clientTokenSet ? "已设置（留空保持不变）" : "请输入或生成 Token";
  return (
    <SettingsSection title="基础配置">
      <SettingsCard>
        <View style={styles.card}>
          <Field label="本机 Agent / Provider">
            <SelectField
              value={draft.provider}
              selectedDisplay={providerDisplay}
              options={providerOptions}
              disabled={saving}
              onChange={onProviderChange}
              title="Provider"
              label="Provider"
              placeholder="Provider"
              emptyText="无可用 Provider"
              field={false}
              testID="model-api-provider"
            />
          </Field>
          <Field label="客户端 Token" hint={tokenHint}>
            <View style={styles.row}>
              <View style={styles.grow}>
                <FormTextInput
                  value={token}
                  onChangeText={onTokenChange}
                  editable={!saving}
                  placeholder={tokenPlaceholder}
                  autoCapitalize="none"
                  autoCorrect={false}
                  monospace
                  testID="model-api-token"
                />
              </View>
              <Button variant="outline" onPress={onGenerateToken} disabled={saving}>
                生成 Token
              </Button>
            </View>
          </Field>
          <Text style={styles.title}>Agent 别名授权</Text>
          <Text style={styles.hint}>
            调用方使用 Agent 别名发起请求，服务端映射到本机 Agent/Provider 配置中的模型。
          </Text>
          {draft.grants.map((grant, index) => (
            <GrantRow
              key={grant.id}
              grant={grant}
              index={index}
              saving={saving}
              providerModels={providerModels}
              modelsLoading={modelsLoading}
              onPatchGrant={onPatchGrant}
              onRemoveGrant={onRemoveGrant}
            />
          ))}
          <View style={styles.row}>
            <Button
              variant="outline"
              onPress={onAddGrant}
              disabled={saving}
              testID="model-api-grant-add"
            >
              添加 Agent 别名
            </Button>
          </View>
          <Field label="请求体上限（字节）">
            <FormTextInput
              value={draft.maxBodyBytes}
              onChangeText={changeMaxBodyBytes}
              editable={!saving}
              keyboardType="numeric"
              testID="model-api-max-body-bytes"
            />
          </Field>
          <Text style={styles.hint}>
            当前约 {formatModelApiBytes(Number(draft.maxBodyBytes) || 0)}
          </Text>
          <Field label="最大并发">
            <FormTextInput
              value={draft.maxConcurrency}
              onChangeText={changeMaxConcurrency}
              editable={!saving}
              keyboardType="numeric"
              testID="model-api-max-concurrency"
            />
          </Field>
          <Field label="默认超时（毫秒）">
            <FormTextInput
              value={draft.defaultDeadlineMs}
              onChangeText={changeDeadline}
              editable={!saving}
              keyboardType="numeric"
              testID="model-api-default-deadline-ms"
            />
          </Field>
          {error ? (
            <Text accessibilityRole="alert" style={styles.error} testID="model-api-error">
              {error}
            </Text>
          ) : null}
          {feedback ? (
            <Text style={styles.ok} testID="model-api-feedback">
              {feedback}
            </Text>
          ) : null}
          <View style={styles.row}>
            <Button onPress={onSave} disabled={saving} loading={saving} testID="model-api-save">
              {saving ? "保存中…" : "保存配置"}
            </Button>
            <Button variant="outline" onPress={onRefresh} disabled={isRefreshing}>
              {isRefreshing ? "刷新中…" : "刷新"}
            </Button>
          </View>
          <Text style={styles.hint}>
            调用地址：POST /api/agent/chat/completions（兼容旧路径 POST
            /api/model/chat/completions；仅 loopback；需携带 Authorization: Bearer Token 和 loopback
            Origin）
          </Text>
          {token ? (
            <Text selectable style={styles.mono} testID="model-api-generated-token">
              当前输入 Token：{token}
            </Text>
          ) : null}
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}

function StatusViewSection({ statusView }: { statusView: ModelApiStatusView }) {
  const aliases =
    statusView.grantAliases.length > 0 ? statusView.grantAliases.join(", ") : "（无）";
  return (
    <SettingsSection title="状态" testID="model-api-status">
      <SettingsCard>
        <View style={styles.card}>
          <Text style={styles.hint}>
            Provider 受支持：{statusView.providerSupported ? "是" : "否"} · 已授权别名：{aliases}
          </Text>
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}

export function ModelApiSettingsPage({ serverId }: { serverId: string }) {
  const supported = useHostFeature(serverId, "modelApi");
  const connected = useHostRuntimeIsConnected(serverId);
  const providerSnapshot = useProvidersSnapshot(serverId, { enabled: supported && connected });
  const {
    config,
    configLoading,
    configError,
    configReady,
    refresh,
    saveConfig,
    statusEnabled,
    statusView,
    invocations,
    isRefreshing,
  } = useModelApi(serverId);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const initialized = useRef(false);

  useEffect(() => {
    if (configReady && !initialized.current) {
      initialized.current = true;
      setDraft(config ? draftFromConfig(config) : emptyDraft());
    }
  }, [config, configReady]);

  const patch = useCallback((value: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...value }));
  }, []);

  const patchGrant = useCallback((id: string, value: Partial<GrantDraft>) => {
    setDraft((current) => ({
      ...current,
      grants: current.grants.map((grant) => {
        if (grant.id !== id) return grant;
        const next = { ...grant, ...value };
        if (value.model !== undefined && value.alias === undefined) {
          const alias = grant.alias.trim();
          if (!alias || alias === grant.model.trim()) {
            next.alias = value.model.trim();
          }
        }
        return next;
      }),
    }));
  }, []);

  const addGrant = useCallback(() => {
    setDraft((current) => ({ ...current, grants: [...current.grants, createGrant()] }));
  }, []);

  const removeGrant = useCallback((id: string) => {
    setDraft((current) => ({
      ...current,
      grants: current.grants.filter((grant) => grant.id !== id),
    }));
  }, []);

  const handleGenerateToken = useCallback(() => {
    setToken(generateToken());
    setFeedback("已生成新的客户端 Token，保存前请复制保存。");
  }, []);

  const submit = useCallback(
    async (nextDraft: Draft = draft, nextToken: string = token) => {
      setError(null);
      setFeedback(null);
      const parsed = parseDraft(nextDraft);
      if (!parsed.config) {
        setError(parsed.error ?? "配置无效");
        return;
      }
      if (!config?.clientTokenSet && !nextToken.trim()) {
        setError("请填写或生成客户端 Token");
        return;
      }
      setSaving(true);
      try {
        const result = await saveConfig(parsed.config, nextToken.trim() || undefined);
        if (result.error) {
          setError(result.error);
          return;
        }
        if (result.config) {
          initialized.current = true;
          setDraft(draftFromConfig(result.config));
        }
        setFeedback(
          nextDraft.enabled ? "已保存并开启对外 Agent 能力" : "已保存，对外 Agent 能力已关闭",
        );
      } catch (cause) {
        setError(errorMessage(cause));
      } finally {
        setSaving(false);
      }
    },
    [config?.clientTokenSet, draft, saveConfig, token],
  );

  const handleToggle = useCallback(
    (enabled: boolean) => {
      const nextDraft = { ...draft, enabled };
      setDraft(nextDraft);
      const parsed = parseDraft(nextDraft);
      if (parsed.config && (config?.clientTokenSet || token.trim())) {
        void submit(nextDraft);
      } else if (enabled) {
        setError(parsed.error ?? "请填写或生成客户端 Token 后保存开启");
      }
    },
    [config?.clientTokenSet, draft, submit, token],
  );

  const providerOptions = useMemo(
    () =>
      MODEL_API_PROVIDER_IDS.map((value) => ({
        id: value,
        value,
        label: MODEL_API_PROVIDER_LABELS[value] ?? value,
      })),
    [],
  );
  const providerDisplay = useMemo(
    () => ({ label: MODEL_API_PROVIDER_LABELS[draft.provider] ?? draft.provider }),
    [draft.provider],
  );
  const providerModels = useMemo(() => {
    const entry = providerSnapshot.entries?.find((item) => item.provider === draft.provider);
    return filterSelectableModels(entry?.models ?? null) ?? [];
  }, [draft.provider, providerSnapshot.entries]);
  const changeProvider = useCallback((value: string) => patch({ provider: value }), [patch]);
  const handleSave = useCallback(() => {
    void submit();
  }, [submit]);
  const handleRefresh = useCallback(() => {
    void refresh();
  }, [refresh]);

  if (!supported) {
    return (
      <Text style={styles.mutedText}>
        当前主机不支持对外 Agent 能力 (modelApi)，请升级 daemon。
      </Text>
    );
  }
  if (!connected) {
    return <Text style={styles.mutedText}>主机未连接，请连接后重试。</Text>;
  }
  return (
    <View testID="model-api-settings-page">
      <StatusCard
        config={config}
        configError={configError}
        configLoading={configLoading}
        configReady={configReady}
        draftEnabled={draft.enabled}
        saving={saving}
        statusEnabled={statusEnabled}
        statusView={statusView}
        onToggle={handleToggle}
      />
      <BasicConfigSection
        config={config}
        draft={draft}
        token={token}
        saving={saving}
        error={error}
        feedback={feedback}
        isRefreshing={isRefreshing}
        providerOptions={providerOptions}
        providerDisplay={providerDisplay}
        providerModels={providerModels}
        modelsLoading={providerSnapshot.isLoading}
        onDraftChange={patch}
        onProviderChange={changeProvider}
        onTokenChange={setToken}
        onGenerateToken={handleGenerateToken}
        onAddGrant={addGrant}
        onPatchGrant={patchGrant}
        onRemoveGrant={removeGrant}
        onSave={handleSave}
        onRefresh={handleRefresh}
      />
      {statusView ? <StatusViewSection statusView={statusView} /> : null}
      <InvocationList invocations={invocations} />
    </View>
  );
}
