import { useCallback, useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, Text, View, useColorScheme } from "react-native";
import { SettingsCard, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import type {
  ModelAggregatorAction,
  ModelAggregatorStatus,
} from "@getpaseo/protocol/model-aggregator";
import {
  buildSavePayload,
  createEmptyQuotaGroup,
  createEmptyRoute,
  createEmptyTarget,
  formFromStatus,
  moveDraft,
  validateForm,
  type AggregatorFormState,
  type AggregatorQuotaCoordinatorMode,
  type AggregatorQuotaGroupDraft,
  type AggregatorRouteDraft,
  type AggregatorTargetDraft,
} from "./model-aggregator-form";

interface PanelProps {
  serverId: string;
}

interface ActionFeedback {
  tone: "info" | "error" | "success";
  text: string;
}

interface AggregatorCallResult {
  ok: boolean;
  status: ModelAggregatorStatus | null;
  error: string | null;
}

type ValidationIssue = ReturnType<typeof validateForm>[number];

function useAggregatorHost(serverId: string, active: boolean) {
  const client = useHostRuntimeClient(serverId);
  const [status, setStatus] = useState<ModelAggregatorStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!client || !active) return;
    try {
      const payload = await client.requestModelAggregator({ type: "status" });
      if (payload.result) {
        setStatus(payload.result);
        setLoadError(null);
      } else {
        setLoadError(payload.error ?? "读取聚合状态失败。");
      }
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    }
  }, [client, active]);

  useEffect(() => {
    if (!active) return;
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh, active]);

  const act = useCallback(
    async (action: ModelAggregatorAction, key: string): Promise<AggregatorCallResult> => {
      if (!client) return { ok: false, status: null, error: "主机未连接。" };
      setBusyKey(key);
      try {
        const payload = await client.requestModelAggregator(action);
        const result: AggregatorCallResult = {
          ok: !payload.error && !!payload.result,
          status: payload.result,
          error: payload.error ?? null,
        };
        if (result.status) setStatus(result.status);
        return result;
      } catch (error) {
        return {
          ok: false,
          status: null,
          error: error instanceof Error ? error.message : String(error),
        };
      } finally {
        setBusyKey(null);
        void refresh();
      }
    },
    [client, refresh],
  );

  return { status, loadError, busyKey, act };
}

function paletteFor(dark: boolean) {
  return {
    dark,
    text: dark ? "#f2f3f5" : "#1f2329",
    muted: dark ? "#a6aab3" : "#646a73",
    border: dark ? "#3a3f47" : "#dee0e3",
    field: dark ? "#26292f" : "#ffffff",
    danger: "#f54a45",
    ok: "#34c724",
    accent: "#3370ff",
  };
}

function makeStyles(palette: ReturnType<typeof paletteFor>) {
  return StyleSheet.create({
    hint: { color: palette.muted, fontSize: 12, lineHeight: 18 },
    row: { flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" },
    field: { marginBottom: 10 },
    label: { color: palette.muted, fontSize: 12, marginBottom: 4 },
    cardTitle: { color: palette.text, fontSize: 14, fontWeight: "600", marginBottom: 8 },
    mono: { fontFamily: "ui-monospace, Menlo, monospace", fontSize: 11, color: palette.text },
    badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
    badgeOk: { backgroundColor: "rgba(52,199,36,0.14)" },
    badgeBad: { backgroundColor: "rgba(245,74,69,0.14)" },
    badgeText: { fontSize: 11, fontWeight: "600" },
    badgeTextOk: { color: palette.ok },
    badgeTextBad: { color: palette.danger },
    issue: { color: palette.danger, fontSize: 12, marginTop: 4 },
    feedback: { fontSize: 12, marginTop: 6 },
    feedbackError: { color: palette.danger },
    feedbackOk: { color: palette.ok },
    feedbackInfo: { color: palette.accent },
    logBox: {
      backgroundColor: palette.dark ? "#15171b" : "#f5f6f7",
      borderRadius: 8,
      padding: 8,
      maxHeight: 220,
    },
    block: {
      borderWidth: 1,
      borderColor: palette.border,
      borderRadius: 10,
      padding: 10,
      marginBottom: 10,
    },
    spacer: { height: 8 },
    flex1: { flex: 1, minWidth: 140 },
    flex2: { flex: 2, minWidth: 180 },
    width120: { width: 120 },
    checksWrap: { marginTop: 6 },
    grow: { flex: 1 },
  });
}

type AggregatorStyles = ReturnType<typeof makeStyles>;

function useAggregatorStyles(): AggregatorStyles {
  const scheme = useColorScheme();
  const dark = scheme === "dark";
  const palette = useMemo(() => paletteFor(dark), [dark]);
  return useMemo(() => makeStyles(palette), [palette]);
}

function feedbackStyleFor(tone: ActionFeedback["tone"] | undefined, styles: AggregatorStyles) {
  if (tone === "error") return styles.feedbackError;
  if (tone === "success") return styles.feedbackOk;
  return styles.feedbackInfo;
}

interface TextFieldProps {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  testID?: string;
  secure?: boolean;
  placeholder?: string;
  keyboardType?: "default" | "numeric";
}

function TextField({
  label,
  value,
  onChangeText,
  testID,
  secure = false,
  placeholder,
  keyboardType,
}: TextFieldProps) {
  const handleChange = useCallback((text: string) => onChangeText(text), [onChangeText]);
  return (
    <Field label={label}>
      <FormTextInput
        value={value}
        onChangeText={handleChange}
        secureTextEntry={secure}
        placeholder={placeholder}
        keyboardType={keyboardType}
        testID={testID}
      />
    </Field>
  );
}

interface ChoiceButtonProps {
  active: boolean;
  onPress: () => void;
  children: string;
}

function ChoiceButton({ active, onPress, children }: ChoiceButtonProps) {
  return (
    <Button size="sm" variant={active ? "default" : "outline"} onPress={onPress}>
      {children}
    </Button>
  );
}

function StatusBadge({
  ok,
  okText,
  badText,
  styles,
}: {
  ok: boolean;
  okText: string;
  badText: string;
  styles: AggregatorStyles;
}) {
  return (
    <View style={[styles.badge, ok ? styles.badgeOk : styles.badgeBad]}>
      <Text style={[styles.badgeText, ok ? styles.badgeTextOk : styles.badgeTextBad]}>
        {ok ? okText : badText}
      </Text>
    </View>
  );
}

interface TargetRowProps {
  target: AggregatorTargetDraft;
  index: number;
  busy: boolean;
  styles: AggregatorStyles;
  onPatch: (id: string, patch: Partial<AggregatorTargetDraft>) => void;
  onTest: (id: string) => void;
  onDelete: (id: string) => void;
}

function TargetRow({ target, index, busy, styles, onPatch, onTest, onDelete }: TargetRowProps) {
  const handleName = useCallback(
    (v: string) => onPatch(target.id, { name: v }),
    [onPatch, target.id],
  );
  const handleBaseUrl = useCallback(
    (v: string) => onPatch(target.id, { baseUrl: v }),
    [onPatch, target.id],
  );
  const handleHeaderName = useCallback(
    (v: string) => onPatch(target.id, { headerName: v }),
    [onPatch, target.id],
  );
  const handleValuePrefix = useCallback(
    (v: string) => onPatch(target.id, { valuePrefix: v }),
    [onPatch, target.id],
  );
  const handleSecret = useCallback(
    (v: string) => onPatch(target.id, { secretInput: v }),
    [onPatch, target.id],
  );
  const handleAuthNone = useCallback(
    () => onPatch(target.id, { authKind: "none" }),
    [onPatch, target.id],
  );
  const handleAuthBearer = useCallback(
    () => onPatch(target.id, { authKind: "bearer" }),
    [onPatch, target.id],
  );
  const handleAuthHeader = useCallback(
    () => onPatch(target.id, { authKind: "header" }),
    [onPatch, target.id],
  );
  const handleTest = useCallback(() => onTest(target.id), [onTest, target.id]);
  const handleDelete = useCallback(() => onDelete(target.id), [onDelete, target.id]);

  return (
    <View style={styles.block} testID={`agg-target-${index}`}>
      <View style={styles.row}>
        <Text style={styles.cardTitle}>目标 {index + 1}</Text>
        <View style={styles.grow} />
        <Button size="sm" variant="outline" loading={busy} onPress={handleTest}>
          测试
        </Button>
        <Button size="sm" variant="ghost" onPress={handleDelete}>
          删除
        </Button>
      </View>
      <TextField label="名称" value={target.name} onChangeText={handleName} />
      <TextField
        label="Base URL"
        value={target.baseUrl}
        onChangeText={handleBaseUrl}
        placeholder="https://ark.cn-beijing.volces.com/api/v3"
      />
      <View style={styles.field}>
        <Text style={styles.label}>认证方式</Text>
        <View style={styles.row}>
          <ChoiceButton active={target.authKind === "none"} onPress={handleAuthNone}>
            无
          </ChoiceButton>
          <ChoiceButton active={target.authKind === "bearer"} onPress={handleAuthBearer}>
            Bearer
          </ChoiceButton>
          <ChoiceButton active={target.authKind === "header"} onPress={handleAuthHeader}>
            自定义头
          </ChoiceButton>
        </View>
      </View>
      {target.authKind === "header" ? (
        <>
          <TextField
            label="请求头名称"
            value={target.headerName}
            onChangeText={handleHeaderName}
            placeholder="X-Api-Key"
          />
          <TextField
            label="值前缀（可空）"
            value={target.valuePrefix}
            onChangeText={handleValuePrefix}
          />
        </>
      ) : null}
      {target.authKind !== "none" ? (
        <>
          <TextField
            label={target.secretConfigured ? "密钥（留空保持不变）" : "密钥"}
            value={target.secretInput}
            onChangeText={handleSecret}
            secure
            testID={`agg-target-secret-${index}`}
          />
          <Text style={styles.hint}>
            {target.secretConfigured
              ? "已保存密钥；输入新值可覆盖。"
              : "密钥仅写入本机 0600 私有快照。"}
          </Text>
        </>
      ) : null}
    </View>
  );
}

interface TargetChoiceProps {
  targetId: string;
  label: string;
  active: boolean;
  onPick: (targetId: string) => void;
}

function TargetChoice({ targetId, label, active, onPick }: TargetChoiceProps) {
  const handlePick = useCallback(() => onPick(targetId), [onPick, targetId]);
  return (
    <ChoiceButton active={active} onPress={handlePick}>
      {label}
    </ChoiceButton>
  );
}

interface QuotaGroupChoiceProps {
  groupId: string;
  label: string;
  active: boolean;
  onPick: (groupId: string) => void;
}

function QuotaGroupChoice({ groupId, label, active, onPick }: QuotaGroupChoiceProps) {
  const handlePick = useCallback(() => onPick(groupId), [onPick, groupId]);
  return (
    <ChoiceButton active={active} onPress={handlePick}>
      {label}
    </ChoiceButton>
  );
}

interface RouteRowProps {
  route: AggregatorRouteDraft;
  index: number;
  targets: AggregatorTargetDraft[];
  quotaGroups: AggregatorQuotaGroupDraft[];
  atFirst: boolean;
  atLast: boolean;
  styles: AggregatorStyles;
  onPatch: (id: string, patch: Partial<AggregatorRouteDraft>) => void;
  onMove: (index: number, delta: number) => void;
  onDelete: (id: string) => void;
}

function RouteRow({
  route,
  index,
  targets,
  quotaGroups,
  atFirst,
  atLast,
  styles,
  onPatch,
  onMove,
  onDelete,
}: RouteRowProps) {
  const handleName = useCallback(
    (v: string) => onPatch(route.id, { name: v }),
    [onPatch, route.id],
  );
  const handlePattern = useCallback(
    (v: string) => onPatch(route.id, { pattern: v }),
    [onPatch, route.id],
  );
  const handlePriority = useCallback(
    (v: string) => onPatch(route.id, { priority: v.replace(/[^0-9-]/g, "") }),
    [onPatch, route.id],
  );
  const handleOverride = useCallback(
    (v: string) => onPatch(route.id, { modelOverride: v }),
    [onPatch, route.id],
  );
  const handleEnabled = useCallback(
    (v: boolean) => onPatch(route.id, { enabled: v }),
    [onPatch, route.id],
  );
  const handleMatchExact = useCallback(
    () => onPatch(route.id, { match: "exact" }),
    [onPatch, route.id],
  );
  const handleMatchPrefix = useCallback(
    () => onPatch(route.id, { match: "prefix" }),
    [onPatch, route.id],
  );
  const handleMatchWildcard = useCallback(
    () => onPatch(route.id, { match: "wildcard" }),
    [onPatch, route.id],
  );
  const handleUp = useCallback(() => onMove(index, -1), [onMove, index]);
  const handleDown = useCallback(() => onMove(index, 1), [onMove, index]);
  const handleDelete = useCallback(() => onDelete(route.id), [onDelete, route.id]);
  const selectTarget = useCallback(
    (targetId: string) => onPatch(route.id, { targetId }),
    [onPatch, route.id],
  );
  const handleQuotaGroup = useCallback(
    (groupValue: string) => onPatch(route.id, { quotaGroupId: groupValue }),
    [onPatch, route.id],
  );

  return (
    <View style={styles.block} testID={`agg-route-${index}`}>
      <View style={styles.row}>
        <Text style={styles.cardTitle}>路由 {index + 1}</Text>
        <View style={styles.grow} />
        <Switch value={route.enabled} onValueChange={handleEnabled} />
        <Button size="sm" variant="ghost" disabled={atFirst} onPress={handleUp}>
          ↑
        </Button>
        <Button size="sm" variant="ghost" disabled={atLast} onPress={handleDown}>
          ↓
        </Button>
        <Button size="sm" variant="ghost" onPress={handleDelete}>
          删除
        </Button>
      </View>
      <TextField label="名称（可空）" value={route.name} onChangeText={handleName} />
      <View style={styles.field}>
        <Text style={styles.label}>匹配方式</Text>
        <View style={styles.row}>
          <ChoiceButton active={route.match === "exact"} onPress={handleMatchExact}>
            精确
          </ChoiceButton>
          <ChoiceButton active={route.match === "prefix"} onPress={handleMatchPrefix}>
            前缀
          </ChoiceButton>
          <ChoiceButton active={route.match === "wildcard"} onPress={handleMatchWildcard}>
            通配 *?
          </ChoiceButton>
        </View>
      </View>
      <TextField
        label="匹配模式（模型名）"
        value={route.pattern}
        onChangeText={handlePattern}
        testID={`agg-route-pattern-${index}`}
        placeholder={route.match === "wildcard" ? "ark/*" : "ep-2026..."}
      />
      <TextField label="优先级（越大越先）" value={route.priority} onChangeText={handlePriority} />
      <View style={styles.field}>
        <Text style={styles.label}>转发目标</Text>
        <View style={styles.row}>
          {targets.map((target) => (
            <TargetChoice
              key={target.id}
              targetId={target.id}
              label={target.name || target.id}
              active={route.targetId === target.id}
              onPick={selectTarget}
            />
          ))}
        </View>
      </View>
      <View style={styles.field}>
        <Text style={styles.label}>额度组（可选）</Text>
        <View style={styles.row}>
          <QuotaGroupChoice
            groupId=""
            label="不使用"
            active={!route.quotaGroupId}
            onPick={handleQuotaGroup}
          />
          {quotaGroups.map((group) => (
            <QuotaGroupChoice
              key={group.id}
              groupId={group.id}
              label={group.name || group.id}
              active={route.quotaGroupId === group.id}
              onPick={handleQuotaGroup}
            />
          ))}
        </View>
      </View>
      <TextField
        label="模型映射（可选，改写上游 model）"
        value={route.modelOverride}
        onChangeText={handleOverride}
      />
    </View>
  );
}

function healthMessage(status: ModelAggregatorStatus | null, loadError: string | null): string {
  if (status?.health === true) {
    return status.port ? `健康检查正常 · 端口 ${status.port}` : "健康检查正常";
  }
  if (status?.health === false) return "健康检查未通过（服务可能仍在启动）。";
  return loadError ?? "尚未取得健康状态。";
}

interface OverviewCardProps {
  status: ModelAggregatorStatus | null;
  loadError: string | null;
  feedback: ActionFeedback | null;
  busyKey: string | null;
  showLogs: boolean;
  onToggleLogs: () => void;
  onInstall: () => void;
  onStop: () => void;
  onRestart: () => void;
  onImport: () => void;
}

function OverviewCard({
  status,
  loadError,
  feedback,
  busyKey,
  showLogs,
  onToggleLogs,
  onInstall,
  onStop,
  onRestart,
  onImport,
}: OverviewCardProps) {
  const styles = useAggregatorStyles();
  const running = status?.running ?? false;
  const checks = status?.checks ?? [];
  const checkOk = (id: string): boolean => checks.find((c) => c.id === id)?.status === "pass";
  const failedChecks = checks.filter((c) => c.status !== "pass");
  const codexPresent = status?.codex?.providerPresent === true;
  const feedbackStyle = feedbackStyleFor(feedback?.tone, styles);

  return (
    <SettingsCard>
      <Text style={styles.hint}>
        Paseo 内置的零依赖透明模型聚合代理：同协议转发到多个目标，按模型名路由；关闭或卸载 Paseo
        后仍可独立运行。
      </Text>
      <View style={styles.spacer} />
      <View style={styles.row}>
        <StatusBadge ok={running} okText="运行中" badText="未运行" styles={styles} />
        <StatusBadge
          ok={checkOk("node")}
          okText="Node ≥ 20"
          badText="Node 不可用"
          styles={styles}
        />
        <StatusBadge ok={checkOk("config")} okText="配置有效" badText="配置异常" styles={styles} />
        <StatusBadge
          ok={checkOk("service")}
          okText="服务已注册"
          badText="服务未注册"
          styles={styles}
        />
        <StatusBadge
          ok={codexPresent}
          okText="Codex 已接入"
          badText="Codex 未接入"
          styles={styles}
        />
      </View>
      {failedChecks.length > 0 ? (
        <View style={styles.checksWrap}>
          {failedChecks.map((check) => (
            <Text key={check.id} style={styles.issue}>
              {check.label}：{check.message}
            </Text>
          ))}
        </View>
      ) : null}
      <View style={styles.spacer} />
      <Text style={styles.hint}>{healthMessage(status, loadError)}</Text>
      {status?.pid ? <Text style={styles.hint}>PID {status.pid}</Text> : null}
      {status?.error ? <Text style={styles.issue}>{status.error}</Text> : null}
      <View style={styles.spacer} />
      <View style={styles.row}>
        <Button size="sm" variant="default" loading={busyKey === "install"} onPress={onInstall}>
          安装/重启
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!running}
          loading={busyKey === "stop"}
          onPress={onStop}
        >
          停止
        </Button>
        <Button size="sm" variant="outline" loading={busyKey === "restart"} onPress={onRestart}>
          重启
        </Button>
        <Button size="sm" variant="outline" loading={busyKey === "import"} onPress={onImport}>
          导入现有代理
        </Button>
        <Button size="sm" variant="outline" onPress={onToggleLogs}>
          {showLogs ? "隐藏日志" : "查看日志"}
        </Button>
      </View>
      {feedback ? <Text style={[styles.feedback, feedbackStyle]}>{feedback.text}</Text> : null}
      {loadError ? <Text style={styles.issue}>{loadError}</Text> : null}
    </SettingsCard>
  );
}

interface LogsCardProps {
  logs: string;
}

function LogsCard({ logs }: LogsCardProps) {
  const styles = useAggregatorStyles();
  return (
    <SettingsCard>
      <Text style={styles.cardTitle}>最近日志</Text>
      <ScrollView style={styles.logBox} testID="aggregator-logs">
        <Text style={styles.mono}>{logs}</Text>
      </ScrollView>
    </SettingsCard>
  );
}

interface ListenCardProps {
  form: AggregatorFormState;
  issues: ValidationIssue[];
  onChange: (patchValue: Partial<AggregatorFormState>) => void;
  onAutostart: (value: boolean) => void;
}

function ListenCard({ form, issues, onChange, onAutostart }: ListenCardProps) {
  const styles = useAggregatorStyles();
  const handleName = useCallback((v: string) => onChange({ name: v }), [onChange]);
  const handleHost = useCallback((v: string) => onChange({ host: v }), [onChange]);
  const handlePort = useCallback(
    (v: string) => onChange({ port: v.replace(/[^0-9]/g, "") }),
    [onChange],
  );
  const handleNodePath = useCallback((v: string) => onChange({ nodePath: v }), [onChange]);
  const handleMaxBody = useCallback(
    (v: string) => onChange({ maxBodyBytes: v.replace(/[^0-9]/g, "") }),
    [onChange],
  );
  const listenIssues = issues.filter((i) => i.field === "host" || i.field === "port");

  return (
    <SettingsCard>
      <Text style={styles.cardTitle}>监听与运行时</Text>
      <TextField label="服务名称" value={form.name} onChangeText={handleName} />
      <View style={styles.row}>
        <View style={styles.flex1}>
          <TextField label="监听地址（首期仅回环）" value={form.host} onChangeText={handleHost} />
        </View>
        <View style={styles.width120}>
          <TextField
            label="端口"
            value={form.port}
            onChangeText={handlePort}
            testID="aggregator-port"
            keyboardType="numeric"
          />
        </View>
      </View>
      <TextField
        label="Node 路径（可空，自动探测 ≥20）"
        value={form.nodePath}
        onChangeText={handleNodePath}
      />
      <TextField
        label="请求体上限（字节）"
        value={form.maxBodyBytes}
        onChangeText={handleMaxBody}
        keyboardType="numeric"
      />
      <View style={styles.row}>
        <Text style={styles.label}>开机/登录自启</Text>
        <Switch value={form.autostart} onValueChange={onAutostart} />
      </View>
      {listenIssues.map((i) => (
        <Text key={i.field} style={styles.issue}>
          {i.message}
        </Text>
      ))}
    </SettingsCard>
  );
}

interface TargetsCardProps {
  targets: AggregatorTargetDraft[];
  busyKey: string | null;
  onAdd: () => void;
  onPatch: (id: string, patch: Partial<AggregatorTargetDraft>) => void;
  onTest: (id: string) => void;
  onDelete: (id: string) => void;
}

function TargetsCard({ targets, busyKey, onAdd, onPatch, onTest, onDelete }: TargetsCardProps) {
  const styles = useAggregatorStyles();
  return (
    <SettingsCard>
      <View style={styles.row}>
        <Text style={styles.cardTitle}>转发目标（{targets.length}）</Text>
        <View style={styles.grow} />
        <Button size="sm" variant="outline" onPress={onAdd}>
          添加目标
        </Button>
      </View>
      {targets.map((target, index) => (
        <TargetRow
          key={target.id}
          target={target}
          index={index}
          busy={busyKey === `testTarget:${target.id}`}
          styles={styles}
          onPatch={onPatch}
          onTest={onTest}
          onDelete={onDelete}
        />
      ))}
      {targets.length === 0 ? <Text style={styles.hint}>还没有目标，点击“添加目标”。</Text> : null}
    </SettingsCard>
  );
}

interface RoutesCardProps {
  routes: AggregatorRouteDraft[];
  targets: AggregatorTargetDraft[];
  quotaGroups: AggregatorQuotaGroupDraft[];
  defaultTargetId: string;
  onAdd: () => void;
  onPatch: (id: string, patch: Partial<AggregatorRouteDraft>) => void;
  onMove: (index: number, delta: number) => void;
  onDelete: (id: string) => void;
  onPickDefault: (id: string) => void;
}

function RoutesCard({
  routes,
  targets,
  quotaGroups,
  defaultTargetId,
  onAdd,
  onPatch,
  onMove,
  onDelete,
  onPickDefault,
}: RoutesCardProps) {
  const styles = useAggregatorStyles();
  return (
    <SettingsCard>
      <View style={styles.row}>
        <Text style={styles.cardTitle}>路由规则（{routes.length}）</Text>
        <View style={styles.grow} />
        <Button size="sm" variant="outline" onPress={onAdd}>
          添加规则
        </Button>
      </View>
      {routes.map((route, index) => (
        <RouteRow
          key={route.id}
          route={route}
          index={index}
          targets={targets}
          quotaGroups={quotaGroups}
          atFirst={index === 0}
          atLast={index === routes.length - 1}
          styles={styles}
          onPatch={onPatch}
          onMove={onMove}
          onDelete={onDelete}
        />
      ))}
      {routes.length === 0 ? (
        <Text style={styles.hint}>还没有规则；未命中规则时使用默认目标。</Text>
      ) : null}
      <View style={styles.field}>
        <Text style={styles.label}>默认目标（无匹配时）</Text>
        <View style={styles.row}>
          {targets.map((target) => (
            <TargetChoice
              key={`default-${target.id}`}
              targetId={target.id}
              label={target.name || target.id}
              active={defaultTargetId === target.id}
              onPick={onPickDefault}
            />
          ))}
        </View>
      </View>
    </SettingsCard>
  );
}

interface QuotaGroupRowProps {
  group: AggregatorQuotaGroupDraft;
  index: number;
  onPatchGroup: (index: number, patchValue: Partial<AggregatorQuotaGroupDraft>) => void;
  onDeleteGroup: (index: number) => void;
}

function QuotaGroupRow({ group, index, onPatchGroup, onDeleteGroup }: QuotaGroupRowProps) {
  const styles = useAggregatorStyles();
  const handleId = useCallback(
    (value: string) => onPatchGroup(index, { id: value }),
    [onPatchGroup, index],
  );
  const handleName = useCallback(
    (value: string) => onPatchGroup(index, { name: value }),
    [onPatchGroup, index],
  );
  const handleTpm = useCallback(
    (value: string) => onPatchGroup(index, { tpm: value.replace(/[^0-9]/g, "") }),
    [onPatchGroup, index],
  );
  const handleDelete = useCallback(() => onDeleteGroup(index), [onDeleteGroup, index]);

  return (
    <View style={styles.block} testID={`agg-quota-group-${index}`}>
      <TextField
        label="额度组 ID（跨机器需一致）"
        value={group.id}
        onChangeText={handleId}
        testID={`agg-quota-group-id-${index}`}
      />
      <View style={styles.row}>
        <View style={styles.flex1}>
          <TextField label="名称" value={group.name} onChangeText={handleName} />
        </View>
        <View style={styles.flex1}>
          <TextField
            label="每分钟 token 数（TPM）"
            value={group.tpm}
            onChangeText={handleTpm}
            testID={`agg-quota-tpm-${index}`}
            keyboardType="numeric"
          />
        </View>
        <Button size="sm" variant="ghost" onPress={handleDelete}>
          删除
        </Button>
      </View>
    </View>
  );
}

interface QuotaCardProps {
  form: AggregatorFormState;
  onChange: (patchValue: Partial<AggregatorFormState>) => void;
  onAddGroup: () => void;
  onPatchGroup: (index: number, patchValue: Partial<AggregatorQuotaGroupDraft>) => void;
  onDeleteGroup: (index: number) => void;
}

function QuotaCard({ form, onChange, onAddGroup, onPatchGroup, onDeleteGroup }: QuotaCardProps) {
  const styles = useAggregatorStyles();
  const handleEnabled = useCallback(
    (value: boolean) => onChange({ quotaEnabled: value }),
    [onChange],
  );
  const handleMaxWait = useCallback(
    (value: string) => onChange({ quotaMaxWaitMs: value.replace(/[^0-9]/g, "") }),
    [onChange],
  );
  const handleSafety = useCallback(
    (value: string) => onChange({ quotaSafetyRatio: value.replace(/[^0-9.]/g, "") }),
    [onChange],
  );
  const handleReserve = useCallback(
    (value: string) => onChange({ quotaOutputReserveTokens: value.replace(/[^0-9]/g, "") }),
    [onChange],
  );
  const handleUrl = useCallback(
    (value: string) => onChange({ quotaCoordinatorUrl: value }),
    [onChange],
  );
  const handleServeHost = useCallback(
    (value: string) => onChange({ quotaCoordinatorServeHost: value }),
    [onChange],
  );
  const handleServePort = useCallback(
    (value: string) => onChange({ quotaCoordinatorServePort: value.replace(/[^0-9]/g, "") }),
    [onChange],
  );
  const handleSecret = useCallback(
    (value: string) => onChange({ quotaCoordinatorSecretInput: value }),
    [onChange],
  );
  const handleFallback = useCallback(
    (value: boolean) => onChange({ quotaCoordinatorFallbackLocal: value }),
    [onChange],
  );
  const setModeLocal = useCallback(
    () => onChange({ quotaCoordinatorMode: "local" as AggregatorQuotaCoordinatorMode }),
    [onChange],
  );
  const setModeClient = useCallback(
    () => onChange({ quotaCoordinatorMode: "client" as AggregatorQuotaCoordinatorMode }),
    [onChange],
  );
  const setModeHost = useCallback(
    () => onChange({ quotaCoordinatorMode: "host" as AggregatorQuotaCoordinatorMode }),
    [onChange],
  );

  return (
    <SettingsCard>
      <View style={styles.row}>
        <Text style={styles.cardTitle}>额度令牌桶（TPM）</Text>
        <View style={styles.grow} />
        <Switch value={form.quotaEnabled} onValueChange={handleEnabled} />
      </View>
      <Text style={styles.hint}>
        请求前按「输入估算 + 输出预留」预扣；响应结束后按 usage
        实际结算（多退少补）。额度不足时在代理内排队，超过等待上限返回 429，交由现有自动续跑兜底。
      </Text>
      <View style={styles.spacer} />
      <View style={styles.row}>
        <View style={styles.flex1}>
          <TextField
            label="等待上限（毫秒，默认 86400000，最大 604800000）"
            value={form.quotaMaxWaitMs}
            onChangeText={handleMaxWait}
            testID="aggregator-quota-max-wait"
            keyboardType="numeric"
          />
        </View>
        <View style={styles.flex1}>
          <TextField
            label="安全系数（0.1–1）"
            value={form.quotaSafetyRatio}
            onChangeText={handleSafety}
            testID="aggregator-quota-safety-ratio"
          />
        </View>
        <View style={styles.flex1}>
          <TextField
            label="输出预留 token（上限）"
            value={form.quotaOutputReserveTokens}
            onChangeText={handleReserve}
            testID="aggregator-quota-reserve"
            keyboardType="numeric"
          />
        </View>
      </View>
      <View style={styles.row}>
        <Text style={styles.cardTitle}>额度组（{form.quotaGroups.length}）</Text>
        <View style={styles.grow} />
        <Button size="sm" variant="outline" onPress={onAddGroup}>
          添加额度组
        </Button>
      </View>
      {form.quotaGroups.map((group, index) => (
        <QuotaGroupRow
          key={group.key ?? group.id}
          group={group}
          index={index}
          onPatchGroup={onPatchGroup}
          onDeleteGroup={onDeleteGroup}
        />
      ))}
      {form.quotaGroups.length === 0 ? (
        <Text style={styles.hint}>
          还没有额度组。同一 API Key + 同一方舟接入点共用一个额度组，并在路由规则中绑定。
        </Text>
      ) : null}
      <View style={styles.field}>
        <Text style={styles.label}>共享额度协调</Text>
        <View style={styles.row}>
          <ChoiceButton active={form.quotaCoordinatorMode === "local"} onPress={setModeLocal}>
            仅本机
          </ChoiceButton>
          <ChoiceButton active={form.quotaCoordinatorMode === "client"} onPress={setModeClient}>
            调用共享端
          </ChoiceButton>
          <ChoiceButton active={form.quotaCoordinatorMode === "host"} onPress={setModeHost}>
            开放共享端
          </ChoiceButton>
        </View>
      </View>
      {form.quotaCoordinatorMode === "client" ? (
        <>
          <TextField
            label="共享协调端 URL"
            value={form.quotaCoordinatorUrl}
            onChangeText={handleUrl}
            placeholder="http://10.0.0.2:8792"
            testID="aggregator-quota-coordinator-url"
          />
          <View style={styles.row}>
            <Text style={styles.label}>远端不可达时退回本机额度桶</Text>
            <Switch value={form.quotaCoordinatorFallbackLocal} onValueChange={handleFallback} />
          </View>
          <Text style={styles.hint}>
            开发机开放共享端后，Mac 在此填写其内网地址即可共用一个令牌桶。
          </Text>
        </>
      ) : null}
      {form.quotaCoordinatorMode === "host" ? (
        <>
          <View style={styles.row}>
            <View style={styles.flex1}>
              <TextField
                label="共享协调端监听地址"
                value={form.quotaCoordinatorServeHost}
                onChangeText={handleServeHost}
                testID="aggregator-quota-serve-host"
              />
            </View>
            <View style={styles.width120}>
              <TextField
                label="端口"
                value={form.quotaCoordinatorServePort}
                onChangeText={handleServePort}
                testID="aggregator-quota-serve-port"
                keyboardType="numeric"
              />
            </View>
          </View>
          <Text style={styles.hint}>修改监听地址/端口并保存后，需安装或重启聚合服务才会生效。</Text>
        </>
      ) : null}
      {form.quotaCoordinatorMode !== "local" ? (
        <>
          <TextField
            label={form.quotaCoordinatorSecretConfigured ? "共享密钥（留空保持不变）" : "共享密钥"}
            value={form.quotaCoordinatorSecretInput}
            onChangeText={handleSecret}
            secure
            testID="aggregator-quota-coordinator-secret"
          />
          <Text style={styles.hint}>
            {form.quotaCoordinatorSecretConfigured
              ? "已保存共享密钥；输入新值可覆盖。"
              : "共享密钥仅写入本机 0600 私有快照，调用方与开放方需保持一致。"}
          </Text>
        </>
      ) : null}
    </SettingsCard>
  );
}

interface RouteTestCardProps {
  model: string;
  result: string | null;
  busy: boolean;
  onModelChange: (value: string) => void;
  onTest: () => void;
}

function RouteTestCard({ model, result, busy, onModelChange, onTest }: RouteTestCardProps) {
  const styles = useAggregatorStyles();
  const handleChange = useCallback((text: string) => onModelChange(text), [onModelChange]);
  return (
    <SettingsCard>
      <Text style={styles.cardTitle}>路由测试</Text>
      <View style={styles.row}>
        <View style={styles.flex2}>
          <FormTextInput
            value={model}
            onChangeText={handleChange}
            placeholder="输入模型名，如 ep-2026... 或 ferry/..."
            testID="aggregator-test-model"
          />
        </View>
        <Button size="sm" variant="default" loading={busy} onPress={onTest}>
          测试匹配
        </Button>
      </View>
      {result ? (
        <Text style={styles.hint} testID="aggregator-test-result">
          {result}
        </Text>
      ) : null}
    </SettingsCard>
  );
}

interface CodexCardProps {
  busy: boolean;
  port: string;
  host: string;
  onWrite: () => void;
  onWriteDefault: () => void;
}

function CodexCard({ busy, port, host, onWrite, onWriteDefault }: CodexCardProps) {
  const styles = useAggregatorStyles();
  return (
    <SettingsCard>
      <Text style={styles.cardTitle}>Codex 接入</Text>
      <Text style={styles.hint}>
        写入 ~/.codex/config.toml 的 [model_providers.aggregator]，指向 http://{host}:{port}
        /v1；会先备份，保留其他 provider。
      </Text>
      <View style={styles.spacer} />
      <View style={styles.row}>
        <Button size="sm" variant="outline" loading={busy} onPress={onWrite}>
          写入配置
        </Button>
        <Button size="sm" variant="default" loading={busy} onPress={onWriteDefault}>
          写入并设为默认
        </Button>
      </View>
    </SettingsCard>
  );
}

interface SaveCardProps {
  issues: ValidationIssue[];
  busySave: boolean;
  busyInstall: boolean;
  onSave: () => void;
  onSaveInstall: () => void;
}

function SaveCard({ issues, busySave, busyInstall, onSave, onSaveInstall }: SaveCardProps) {
  const styles = useAggregatorStyles();
  const visibleIssues = issues.slice(0, 6);
  return (
    <SettingsCard>
      {issues.length > 0 ? (
        <View testID="aggregator-issues">
          {visibleIssues.map((issue) => (
            <Text key={`${issue.field}-${issue.message}`} style={styles.issue}>
              • {issue.message}
            </Text>
          ))}
        </View>
      ) : null}
      <View style={styles.row}>
        <Button size="sm" variant="secondary" loading={busySave} onPress={onSave}>
          保存配置
        </Button>
        <Button size="sm" variant="default" loading={busyInstall} onPress={onSaveInstall}>
          保存并安装/重启
        </Button>
      </View>
      <Text style={styles.hint}>保存只写入私有快照与运行时文件；密钥不会回传到界面或日志。</Text>
    </SettingsCard>
  );
}

export function ModelAggregatorConfigPanel({ serverId }: PanelProps) {
  const enabled = useHostFeature(serverId, "modelAggregator");
  const host = useAggregatorHost(serverId, enabled);
  const styles = useAggregatorStyles();
  const [form, setForm] = useState<AggregatorFormState | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const [showLogs, setShowLogs] = useState(false);
  const [testModel, setTestModel] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);

  useEffect(() => {
    if (host.status && !form) setForm(formFromStatus(host.status));
  }, [host.status, form]);

  const patch = useCallback((patchValue: Partial<AggregatorFormState>) => {
    setForm((current) => (current ? { ...current, ...patchValue } : current));
  }, []);

  const patchTarget = useCallback((id: string, patchValue: Partial<AggregatorTargetDraft>) => {
    setForm((current) =>
      current
        ? {
            ...current,
            targets: current.targets.map((t) => (t.id === id ? { ...t, ...patchValue } : t)),
          }
        : current,
    );
  }, []);

  const patchRoute = useCallback((id: string, patchValue: Partial<AggregatorRouteDraft>) => {
    setForm((current) =>
      current
        ? {
            ...current,
            routes: current.routes.map((r) => (r.id === id ? { ...r, ...patchValue } : r)),
          }
        : current,
    );
  }, []);

  const patchQuotaGroup = useCallback(
    (index: number, patchValue: Partial<AggregatorQuotaGroupDraft>) => {
      setForm((current) =>
        current
          ? {
              ...current,
              quotaGroups: current.quotaGroups.map((group, i) =>
                i === index ? { ...group, ...patchValue } : group,
              ),
            }
          : current,
      );
    },
    [],
  );

  const addQuotaGroup = useCallback(() => {
    setForm((current) =>
      current
        ? { ...current, quotaGroups: [...current.quotaGroups, createEmptyQuotaGroup()] }
        : current,
    );
  }, []);

  const removeQuotaGroup = useCallback((index: number) => {
    setForm((current) => {
      if (!current) return current;
      const removedId = current.quotaGroups[index]?.id;
      return {
        ...current,
        quotaGroups: current.quotaGroups.filter((_, i) => i !== index),
        routes: current.routes.map((route) =>
          removedId && route.quotaGroupId === removedId ? { ...route, quotaGroupId: "" } : route,
        ),
      };
    });
  }, []);

  const addTarget = useCallback(() => {
    setForm((current) =>
      current ? { ...current, targets: [...current.targets, createEmptyTarget()] } : current,
    );
  }, []);

  const removeTarget = useCallback((id: string) => {
    setForm((current) =>
      current ? { ...current, targets: current.targets.filter((t) => t.id !== id) } : current,
    );
  }, []);

  const addRoute = useCallback(() => {
    setForm((current) =>
      current
        ? {
            ...current,
            routes: [...current.routes, createEmptyRoute(current.targets[0]?.id ?? "")],
          }
        : current,
    );
  }, []);

  const removeRoute = useCallback((id: string) => {
    setForm((current) =>
      current ? { ...current, routes: current.routes.filter((r) => r.id !== id) } : current,
    );
  }, []);

  const moveRoute = useCallback((index: number, delta: number) => {
    setForm((current) =>
      current ? { ...current, routes: moveDraft(current.routes, index, delta) } : current,
    );
  }, []);

  const pickDefaultTarget = useCallback((id: string) => patch({ defaultTargetId: id }), [patch]);
  const handleAutostart = useCallback((value: boolean) => patch({ autostart: value }), [patch]);

  const handleSave = useCallback(
    async (installAfterSave: boolean) => {
      if (!form) return;
      const found = validateForm(form);
      if (found.length > 0) {
        setFeedback({ tone: "error", text: found[0]?.message ?? "配置校验未通过。" });
        return;
      }
      const { config, secrets } = buildSavePayload(form);
      const response = await host.act(
        { type: "save", config, secrets },
        installAfterSave ? "install" : "save",
      );
      if (response.ok) {
        setFeedback({
          tone: "success",
          text: installAfterSave ? "已保存并安装/重启聚合服务。" : "配置已保存。",
        });
        if (response.status) setForm(formFromStatus(response.status));
      } else {
        setFeedback({ tone: "error", text: response.error ?? "保存失败。" });
      }
    },
    [form, host],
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

  const handleImport = useCallback(async () => {
    const response = await host.act({ type: "importExisting" }, "import");
    if (response.ok) {
      setFeedback({ tone: "success", text: "已导入现有聚合配置。" });
      if (response.status) setForm(formFromStatus(response.status));
    } else {
      setFeedback({ tone: "error", text: response.error ?? "导入失败。" });
    }
  }, [host]);

  const handleCodex = useCallback(
    async (makeDefault: boolean) => {
      const response = await host.act({ type: "writeCodexProfile", makeDefault }, "codex");
      if (response.ok) {
        setFeedback({ tone: "success", text: "已写入 Codex 配置。" });
      } else {
        setFeedback({ tone: "error", text: response.error ?? "写入 Codex 配置失败。" });
      }
    },
    [host],
  );

  const handleTestRoute = useCallback(async () => {
    const model = testModel.trim();
    if (!model) {
      setTestResult("请输入要测试的模型名。");
      return;
    }
    const response = await host.act({ type: "testRoute", model }, "testRoute");
    if (!response.ok) {
      setTestResult(response.error ?? "测试失败。");
      return;
    }
    const result = response.status?.routeTest;
    if (!result) {
      setTestResult("测试完成。");
      return;
    }
    const head = result.matched ? "✓ 命中" : "✗ 未命中";
    const routePart = result.routeName ? ` · ${result.routeName}` : "";
    const targetPart = result.targetName ? ` → ${result.targetName}` : "";
    const urlPart = result.finalUrl ? ` ${result.finalUrl}` : "";
    const modelPart = result.upstreamModel ? ` (model=${result.upstreamModel})` : "";
    const errorPart = result.error ? ` · ${result.error}` : "";
    setTestResult(`${head}${routePart}${targetPart}${urlPart}${modelPart}${errorPart}`);
  }, [testModel, host]);

  const handleTestTarget = useCallback(
    async (targetId: string) => {
      const response = await host.act({ type: "testTarget", targetId }, `testTarget:${targetId}`);
      const result = response.status?.targetTest;
      const name = form?.targets.find((t) => t.id === targetId)?.name ?? targetId;
      if (response.ok && result) {
        const reachable = result.ok ? "可达" : "不可达";
        const statusPart = result.status ? ` (HTTP ${result.status})` : "";
        const msPart = result.ms != null ? ` ${result.ms}ms` : "";
        const errorPart = result.error ? ` ${result.error}` : "";
        setFeedback({
          tone: result.ok ? "success" : "error",
          text: `${name}: ${reachable}${statusPart}${msPart}${errorPart}`,
        });
      } else {
        setFeedback({ tone: "error", text: response.error ?? "目标测试失败。" });
      }
    },
    [form, host],
  );

  const handleTestModelChange = useCallback((text: string) => setTestModel(text), []);
  const handleToggleLogs = useCallback(() => setShowLogs((v) => !v), []);
  const handleSavePlain = useCallback(() => void handleSave(false), [handleSave]);
  const handleSaveInstall = useCallback(() => void handleSave(true), [handleSave]);
  const handleInstall = useCallback(() => void handleLifecycle("install"), [handleLifecycle]);
  const handleStop = useCallback(() => void handleLifecycle("stop"), [handleLifecycle]);
  const handleRestart = useCallback(() => void handleLifecycle("restart"), [handleLifecycle]);
  const handleCodexPlain = useCallback(() => void handleCodex(false), [handleCodex]);
  const handleCodexDefault = useCallback(() => void handleCodex(true), [handleCodex]);

  if (!enabled) return null;

  const issues = form ? validateForm(form) : [];
  const logs = host.status?.logs ?? "";

  return (
    <SettingsSection title="模型聚合透明代理" testID="model-aggregator-settings-page">
      <OverviewCard
        status={host.status}
        loadError={host.loadError}
        feedback={feedback}
        busyKey={host.busyKey}
        showLogs={showLogs}
        onToggleLogs={handleToggleLogs}
        onInstall={handleInstall}
        onStop={handleStop}
        onRestart={handleRestart}
        onImport={handleImport}
      />
      {showLogs && logs ? <LogsCard logs={logs} /> : null}
      {form ? (
        <>
          <ListenCard form={form} issues={issues} onChange={patch} onAutostart={handleAutostart} />
          <TargetsCard
            targets={form.targets}
            busyKey={host.busyKey}
            onAdd={addTarget}
            onPatch={patchTarget}
            onTest={handleTestTarget}
            onDelete={removeTarget}
          />
          <RoutesCard
            routes={form.routes}
            targets={form.targets}
            quotaGroups={form.quotaGroups}
            defaultTargetId={form.defaultTargetId}
            onAdd={addRoute}
            onPatch={patchRoute}
            onMove={moveRoute}
            onDelete={removeRoute}
            onPickDefault={pickDefaultTarget}
          />
          <QuotaCard
            form={form}
            onChange={patch}
            onAddGroup={addQuotaGroup}
            onPatchGroup={patchQuotaGroup}
            onDeleteGroup={removeQuotaGroup}
          />
          <RouteTestCard
            model={testModel}
            result={testResult}
            busy={host.busyKey === "testRoute"}
            onModelChange={handleTestModelChange}
            onTest={handleTestRoute}
          />
          <CodexCard
            busy={host.busyKey === "codex"}
            port={form.port}
            host={form.host}
            onWrite={handleCodexPlain}
            onWriteDefault={handleCodexDefault}
          />
          <SaveCard
            issues={issues}
            busySave={host.busyKey === "save"}
            busyInstall={host.busyKey === "install"}
            onSave={handleSavePlain}
            onSaveInstall={handleSaveInstall}
          />
        </>
      ) : (
        <SettingsCard>
          <Text style={styles.hint}>{host.loadError ?? "正在加载聚合配置…"}</Text>
        </SettingsCard>
      )}
    </SettingsSection>
  );
}
