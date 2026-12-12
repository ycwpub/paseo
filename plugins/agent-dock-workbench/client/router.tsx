import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  TextInput,
  Pressable,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useRpc, useSubscription, type PluginScreenProps } from "@getpaseo/plugin/client";
import {
  routerGet,
  routerMutate,
  routerDryRun,
  routerWatch,
  type RouterSnapshot,
  type RouterCommand,
} from "../shared/router.js";

const initialSource = JSON.stringify(
  {
    name: "GitHub 消息源",
    kind: "webhook",
    config: {
      correlation: { mode: "object", reopen: true },
      allowedRepos: ["owner/repo"],
      actions: ["comment"],
      dryRun: true,
      provider: "codex",
      cwd: "/tmp",
    },
    secrets: { signingSecret: "" },
    secretRefs: [],
  },
  null,
  2,
);
function RouterButton({
  label,
  onPress,
  disabled,
  box,
  color,
}: {
  label: string;
  onPress: () => void;
  disabled: boolean;
  box: StyleProp<ViewStyle>;
  color: StyleProp<TextStyle>;
}) {
  const action = useRef(onPress);
  action.current = onPress;
  const press = useCallback(() => action.current(), []);
  return (
    <Pressable accessibilityRole="button" disabled={disabled} style={box} onPress={press}>
      <Text style={color}>{label}</Text>
    </Pressable>
  );
}
export function RouterPanel({ theme, navigation, host }: PluginScreenProps) {
  const load = useRpc(routerGet),
    mutate = useRpc(routerMutate),
    dryRun = useRpc(routerDryRun);
  const [state, setState] = useState<RouterSnapshot | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [source, setSource] = useState(initialSource),
    [sourceId, setSourceId] = useState(""),
    [status, setStatus] = useState("all");
  const [fixture, setFixture] = useState('{"sourceId":"","body":"{}","headers":{}}'),
    [preview, setPreview] = useState("");
  const [action, setAction] = useState(
    '{"sourceId":"","actionType":"comment","target":"owner/repo#1","body":"","idempotencyKey":""}',
  );
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const watch = useSubscription(routerWatch, { afterRevision: 0 }, (value) =>
    setState((current) => (current && current.revision > value.revision ? current : value)),
  );
  useEffect(() => {
    let active = true;
    void load({})
      .then((value) => {
        if (active) setState(value);
        return undefined;
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [load]);
  const busyRef = useRef(false);
  const run = useCallback(
    (work: () => Promise<unknown>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setError("");
      void work()
        .then(() => load({}))
        .then(setState)
        .catch((e) => setError(e instanceof Error ? e.message : String(e)))
        .finally(() => {
          busyRef.current = false;
          setBusy(false);
        });
    },
    [load],
  );
  const command = useCallback((input: RouterCommand) => run(() => mutate(input)), [run, mutate]);
  const box = useMemo(
    () => ({
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: 8,
      padding: 10,
    }),
    [theme.colors.border],
  );
  const color = useMemo(() => ({ color: theme.colors.foreground }), [theme.colors.foreground]);
  const styles = useMemo(
    () =>
      ({
        field: { ...box, ...color, minHeight: 40 },
        multilineField: { ...box, ...color, minHeight: 120 },
        container: { padding: 20, gap: 14 },
        heading: { ...color, fontSize: 24 },
        muted: { color: theme.colors.foregroundMuted },
        danger: { color: theme.colors.statusDanger },
        actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
        subheading: { ...color, fontSize: 18 },
        card: { ...box, gap: 8 },
        wrappedActions: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
      }) as const,
    [box, color, theme.colors.foregroundMuted, theme.colors.statusDanger],
  );
  const button = useCallback(
    (label: string, onPress: () => void) => (
      <RouterButton label={label} onPress={onPress} disabled={busy} box={box} color={color} />
    ),
    [busy, box, color],
  );
  const field = (
    label: string,
    value: string,
    change: (value: string) => void,
    multiline = false,
  ) => (
    <TextInput
      accessibilityLabel={label}
      placeholder={label}
      placeholderTextColor={theme.colors.foregroundMuted}
      value={value}
      onChangeText={change}
      multiline={multiline}
      style={multiline ? styles.multilineField : styles.field}
    />
  );
  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.heading}>消息源与路由</Text>
      <Text style={styles.muted}>
        真实 Paseo Agent · 持久队列 · 外部写入逐项确认 · 实时订阅 {watch.status}
      </Text>
      {error ? (
        <Text accessibilityRole="alert" style={styles.danger}>
          {error}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {button("刷新", () => run(async () => {}))}
        {button(state?.paused ? "恢复路由" : "暂停路由", () =>
          command({ op: "router.pause", paused: !state?.paused }),
        )}
        {button("处理持久队列", () => command({ op: "router.tick" }))}
        {button("打开协调 Agent", () => command({ op: "router.open" }))}
        {state?.routerSessionId &&
          navigation &&
          button("查看协调会话", () =>
            navigation.openAgent({
              agentId: state.routerSessionId!,
              serverId: host.id,
            }),
          )}
      </View>
      {state && (
        <Text style={color}>
          事件待处理 {state.diagnostics.pendingEvents} · 通知待投递 {state.diagnostics.pendingInbox}{" "}
          · 最老通知 {Math.round(state.diagnostics.oldestInboxAgeMs / 1000)}秒 · 待确认{" "}
          {state.diagnostics.awaitingConfirmation} · 结果不确定 {state.diagnostics.uncertainActions}
        </Text>
      )}
      <Text style={styles.subheading}>消息源</Text>
      {state?.sources.map((item) => (
        <View key={item.id} style={styles.card}>
          <Text style={color}>
            {item.name} · {item.kind} · {item.status} · {item.enabled ? "已启用" : "已停用"}
          </Text>
          <Text selectable style={color}>
            ID {item.id} · checkpoint {item.checkpoint ?? "无"} · 上次心跳 {item.lastSeenAt ?? "无"}
          </Text>
          <Text style={color}>
            签名密钥 {item.hasSigningSecret ? "已配置" : "未配置"} · 回写令牌{" "}
            {item.hasActionToken ? "已配置" : "未配置"} ·{" "}
            {item.config.dryRun ? "仅通知" : "允许委派 Worker"}
          </Text>
          {item.lastError && <Text style={styles.danger}>{item.lastError}</Text>}
          <Text selectable style={color}>
            POST /api/sources/{item.id}/events 或 /github/webhook
          </Text>
          <View style={styles.actions}>
            {button(item.enabled ? "停用" : "启用", () =>
              command({
                op: "source.enabled",
                sourceId: item.id,
                enabled: !item.enabled,
              }),
            )}
            {button("编辑配置", () => {
              setSource(
                JSON.stringify(
                  {
                    id: item.id,
                    name: item.name,
                    kind: item.kind,
                    enabled: item.enabled,
                    config: item.config,
                    secretRefs: item.secretRefs,
                  },
                  null,
                  2,
                ),
              );
              setSourceId(item.id);
            })}
            {button("只看此来源", () => setSourceId(item.id))}
          </View>
        </View>
      ))}
      <Text style={color}>
        创建或编辑来源。密钥只写不回显；省略 secrets 保留原密钥。poll / stream / worker
        需宿主注册真实驱动。
      </Text>
      {field("消息源配置 JSON", source, setSource, true)}
      {button("保存消息源", () =>
        run(() =>
          mutate({ op: "source.save", source: JSON.parse(source) }).then(() =>
            setSource(initialSource),
          ),
        ),
      )}
      <Text style={styles.subheading}>签名事件预检</Text>
      {field("签名事件 JSON", fixture, setFixture, true)}
      {button("校验但不派发", () =>
        run(async () => {
          setPreview(JSON.stringify(await dryRun(JSON.parse(fixture)), null, 2));
        }),
      )}
      {preview && (
        <Text selectable style={color}>
          {preview}
        </Text>
      )}
      <Text style={styles.subheading}>关联 Case</Text>
      {field("按消息源 ID 筛选", sourceId, setSourceId)}
      <View style={styles.actions}>
        {["all", "open", "waiting", "closed"].map((value) => (
          <View key={value}>
            {button({ all: "全部", open: "打开", waiting: "等待", closed: "已关闭" }[value]!, () =>
              setStatus(value),
            )}
          </View>
        ))}
      </View>
      {state?.cases
        .filter(
          (item) =>
            (!sourceId || item.sourceId === sourceId) &&
            (status === "all" || item.status === status),
        )
        .map((item) => (
          <View key={item.id} style={styles.card}>
            <Text style={color}>
              {item.title} · {item.status}
            </Text>
            <Text selectable style={color}>
              {item.correlationKey} · {item.summary}
            </Text>
            <Text style={color}>{item.closeReason ?? ""}</Text>
            <View style={styles.wrappedActions}>
              {item.primarySessionId &&
                navigation &&
                button("查看 Worker", () =>
                  navigation.openAgent({
                    agentId: item.primarySessionId!,
                    serverId: host.id,
                  }),
                )}
              {button(item.status === "closed" ? "重开" : "关闭 Case", () =>
                command(
                  item.status === "closed"
                    ? { op: "case.reopen", caseId: item.id }
                    : {
                        op: "case.close",
                        caseId: item.id,
                        reason: "用户在路由面板关闭",
                      },
                ),
              )}
            </View>
          </View>
        ))}
      <Text style={styles.subheading}>Action Outbox</Text>
      <Text style={color}>
        comment 是已实现的 GitHub 动作；其他上游声明动作会明确拒绝。确认仅针对当前仓库、目标及正文。
      </Text>
      {field("回写草稿 JSON", action, setAction, true)}
      {button("保存待确认草稿", () =>
        run(() => mutate({ op: "action.queue", action: JSON.parse(action) })),
      )}
      {state?.actions.map((item) => (
        <View key={item.id} style={styles.card}>
          <Text style={color}>
            {item.actionType} → {item.target} · {item.status} · 尝试 {item.attempts}
          </Text>
          <Text selectable style={color}>
            {item.body}
          </Text>
          {item.lastError && <Text style={styles.danger}>{item.lastError}</Text>}
          {!["succeeded", "running", "pending"].includes(item.status) &&
            button(confirmation === item.id ? "确认此目标及正文并允许回写" : "审阅回写", () => {
              if (confirmation !== item.id) setConfirmation(item.id);
              else {
                command({
                  op: item.status === "awaiting_confirmation" ? "action.confirm" : "action.retry",
                  actionId: item.id,
                  digest: item.confirmationDigest,
                });
                setConfirmation(null);
              }
            })}
        </View>
      ))}
      <Text style={styles.subheading}>事件、Watch 与诊断</Text>
      {state?.events
        .filter((item) => !sourceId || item.sourceId === sourceId)
        .slice(-30)
        .toReversed()
        .map((item) => (
          <View key={item.id} style={box}>
            <Text selectable style={color}>
              {item.envelope.eventType} · {item.status} · {item.decision?.decision ?? "待判定"} ·{" "}
              {item.error ?? item.decision?.reason} · trace {item.envelope.traceId}
            </Text>
            {item.status === "dead" &&
              button("重试事件", () => command({ op: "event.retry", eventId: item.id }))}
          </View>
        ))}
      {state?.watches.map((item) => (
        <Text key={item.id} style={color}>
          Watch {item.on.join(", ")} · {item.status} · 到期 {item.expiresAt ?? "不限"}
        </Text>
      ))}
      {state?.inbox.slice(-20).map((item) => (
        <Text key={item.id} style={color}>
          通知 {item.kind} · {item.status} · {item.lastError ?? ""}
        </Text>
      ))}
      {state?.audits
        .slice(-30)
        .toReversed()
        .map((item) => (
          <Text selectable key={item.seq} style={styles.muted}>
            {item.createdAt} · {item.kind} · {item.summary}
          </Text>
        ))}
    </ScrollView>
  );
}
