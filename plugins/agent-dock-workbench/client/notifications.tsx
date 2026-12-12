import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useRpc,
  useSubscription,
  type PluginScreenProps,
  type PluginClientContext,
} from "@getpaseo/plugin/client";
import {
  notificationsChanged,
  notificationsGet,
  notificationsManual,
  notificationsPresence,
  notificationsSave,
  notificationsTest,
  type NotificationConfig,
} from "../shared/notifications.js";

interface PresenceInput {
  clientId: string;
  focused: boolean;
}

export function startNotificationPresence(
  report: (input: PresenceInput) => Promise<unknown>,
  options: { web?: boolean; clientId?: string } = {},
): () => void {
  const web = options.web ?? typeof document !== "undefined";
  const clientId =
    options.clientId ?? `presence-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let stopped = false;
  let blurred = false;
  let pending = Promise.resolve();
  const send = (focused: boolean) => {
    pending = pending
      .then(async () => {
        await report({ clientId, focused });
        return undefined;
      })
      .catch(() => {});
  };
  const focused = () =>
    web
      ? !blurred && document.visibilityState === "visible" && document.hasFocus()
      : AppState.currentState === "active";
  const heartbeat = () => {
    if (!stopped) send(focused());
  };
  const focus = () => {
    blurred = false;
    heartbeat();
  };
  const blur = () => {
    blurred = true;
    heartbeat();
  };
  const observer = AppState.addEventListener("change", heartbeat);
  if (web) {
    document.addEventListener("visibilitychange", heartbeat);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    window.addEventListener("pagehide", blur);
    window.addEventListener("pageshow", focus);
  }
  heartbeat();
  const timer = setInterval(heartbeat, 10000);
  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    observer.remove();
    if (web) {
      document.removeEventListener("visibilitychange", heartbeat);
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
      window.removeEventListener("pagehide", blur);
      window.removeEventListener("pageshow", focus);
    }
    send(false);
  };
}

export function contributeNotificationPresence(
  client: Pick<PluginClientContext, "rpc">,
): () => void {
  return startNotificationPresence((input) => client.rpc(notificationsPresence, input));
}

function NotificationButton({
  label,
  run,
  pending,
  style,
  textStyle,
}: {
  label: string;
  run: () => void;
  pending: boolean;
  style: StyleProp<ViewStyle>;
  textStyle: StyleProp<TextStyle>;
}) {
  const action = useRef(run);
  action.current = run;
  const press = useCallback(() => action.current(), []);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={pending}
      onPress={press}
      style={style}
    >
      <Text style={textStyle}>{label}</Text>
    </Pressable>
  );
}

function panelError(
  query: Error | null,
  action: Error | null,
  subscription: ReturnType<typeof useSubscription>,
): string | null {
  if (query) return query.message;
  if (action) return action.message;
  return subscription.status === "error" ? subscription.error.message : null;
}

export function NotificationsPanel({ theme, layout, host }: PluginScreenProps) {
  const get = useRpc(notificationsGet);
  const save = useRpc(notificationsSave);
  const manual = useRpc(notificationsManual);
  const test = useRpc(notificationsTest);
  const presence = useRpc(notificationsPresence);
  const cache = useQueryClient();
  const key = useMemo(() => ["agent-dock-notifications", host.id], [host.id]);
  const query = useQuery({ queryKey: key, queryFn: () => get({}) });
  const subscription = useSubscription(notificationsChanged, {}, (snapshot) =>
    cache.setQueryData(key, snapshot),
  );
  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const editDraft = useCallback((value: string) => {
    setDraft(value);
    setDirty(true);
  }, []);
  const [message, setMessage] = useState("");
  const [urgent, setUrgent] = useState(false);
  const [ask, setAsk] = useState(false);
  const [receipt, setReceipt] = useState("");
  const [clientId] = useState(
    () => `${host.id}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  useEffect(() => {
    if (query.data && !dirty) setDraft(JSON.stringify(query.data.config, null, 2));
  }, [query.data, dirty]);
  useEffect(
    () => startNotificationPresence(presence, { clientId, web: layout.platform === "web" }),
    [presence, clientId, layout.platform],
  );
  const action = useMutation({
    mutationFn: (run: () => Promise<string>) => run(),
    onSuccess: (result) => {
      setReceipt(result);
      void query.refetch();
    },
  });
  const styles = useMemo(
    () =>
      StyleSheet.create({
        root: { flex: 1, backgroundColor: theme.colors.surface0 },
        content: { padding: layout.compact ? 16 : 24, gap: 12 },
        title: { color: theme.colors.foreground, fontSize: 20, fontWeight: "600" },
        text: { color: theme.colors.foreground },
        muted: { color: theme.colors.foregroundMuted },
        row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
        button: {
          padding: 10,
          borderWidth: 1,
          borderColor: theme.colors.foregroundMuted,
          borderRadius: 6,
        },
        input: {
          color: theme.colors.foreground,
          borderWidth: 1,
          borderColor: theme.colors.foregroundMuted,
          padding: 12,
          borderRadius: 6,
          minHeight: 80,
          textAlignVertical: "top",
        },
        editor: { minHeight: 320 },
        card: {
          padding: 12,
          borderWidth: 1,
          borderColor: theme.colors.foregroundMuted,
          borderRadius: 6,
          gap: 8,
        },
      }),
    [theme.colors, layout.compact],
  );
  const button = useCallback(
    (label: string, run: () => void) => (
      <NotificationButton
        label={label}
        run={run}
        pending={action.isPending}
        style={styles.button}
        textStyle={styles.text}
      />
    ),
    [action.isPending, styles],
  );
  const quick = (patch: Partial<NotificationConfig>) =>
    action.mutate(async () => {
      await save(patch);
      return "规则已保存";
    });
  const state = query.data;
  const editorStyle = useMemo(() => StyleSheet.flatten([styles.input, styles.editor]), [styles]);
  const error = panelError(query.error, action.error, subscription);
  if (!state)
    return (
      <View style={styles.root}>
        <Text style={styles.text}>{error ?? "正在读取配置"}</Text>
      </View>
    );
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.title}>通知规则与通道</Text>
      <Text style={styles.muted}>
        主机：{host.label}；{subscription.status === "live" ? "实时连接" : "实时连接未就绪"}；待合并{" "}
        {state.pending ?? 0} 项
      </Text>
      {query.isPending && <Text style={styles.muted}>正在读取配置</Text>}
      {error && (
        <Text accessibilityRole="alert" style={styles.text}>
          {error}
        </Text>
      )}
      <View style={styles.row}>
        {button(state.config.enabled ? "关闭通知" : "开启通知", () =>
          quick({ enabled: !state.config.enabled }),
        )}
        {button("定时任务仅失败提醒", () => quick({ scheduled: "failed_only" }))}
        {button("刷新", () => {
          void query.refetch();
        })}
      </View>
      <Text style={styles.title}>规则配置</Text>
      <Text style={styles.muted}>
        normal 普通任务；subtasks 子任务；scheduled 为 all / failed_only /
        off。内部维护任务和用户停止不提醒。minDurationMs 仅过滤完成事件；batchWindowMs
        合并同会话事件；cooldownMs 语义去重。urgent / ask 立即发送并绕过离开门控。
      </Text>
      <Text style={styles.muted}>
        支持 generic、lark、dingtalk、wecom、bark、ntfy、slack、discord。Webhook
        地址、密钥与请求头已脱敏；保留 __KEEP_SECRET__ 不会清除已有凭据。secret 空字符串、headers
        空对象可显式清除。
      </Text>
      <TextInput
        accessibilityLabel="通知配置 JSON"
        multiline
        autoCapitalize="none"
        autoCorrect={false}
        value={draft}
        onChangeText={editDraft}
        style={editorStyle}
      />
      <View style={styles.row}>
        {button("保存配置", () =>
          action.mutate(async () => {
            await save(JSON.parse(draft));
            setDirty(false);
            return "配置已持久化";
          }),
        )}
        {button("放弃编辑", () => {
          setDirty(false);
          if (state) setDraft(JSON.stringify(state.config, null, 2));
        })}
      </View>
      <Text style={styles.title}>手动提醒</Text>
      <TextInput
        accessibilityLabel="提醒正文"
        multiline
        value={message}
        onChangeText={setMessage}
        style={styles.input}
      />
      <View style={styles.row}>
        {button(`紧急：${urgent ? "是" : "否"}`, () => setUrgent(!urgent))}
        {button(`需要拍板：${ask ? "是" : "否"}`, () => setAsk(!ask))}
        {button("发送提醒", () =>
          action.mutate(async () => {
            const result = await manual({ text: message, urgent, ask });
            const labels: Record<string, string> = {
              delivered: "至少一个通道返回接收成功；不代表终端已展示",
              not_delivered: "没有通道确认接收，请检查诊断",
              cooldown: "相同提醒处于冷却期",
              disabled: "通知已关闭",
              queued: "提醒已加入合并队列",
              closed: "通知服务已停止",
            };
            return labels[result.status] ?? `规则结果：${result.status}`;
          }),
        )}
      </View>
      <Text style={styles.title}>通道测试</Text>
      <Text style={styles.muted}>
        会向已保存的指定通道实际发送测试提醒。测试不受规则、离开门控和通道开关限制。
      </Text>
      <View style={styles.row}>
        {[
          { id: "native", name: "Paseo 原生" },
          ...(state.config.webhooks ?? []),
          { id: "command", name: "本地命令" },
        ].map((channel) => (
          <View key={channel.id}>
            {button(`测试 ${channel.name}`, () =>
              action.mutate(async () => {
                const result = await test({ channel: channel.id });
                return `${channel.name}：${
                  result.ok
                    ? "接口确认接收（非终端展示确认）"
                    : (result.error ?? result.detail ?? "未接收")
                }；尝试 ${result.attempts} 次`;
              }),
            )}
          </View>
        ))}
      </View>
      <Text style={styles.title}>本地主机确认</Text>
      <Text selectable style={styles.muted}>
        command.enabled 仅在 daemon 主机人工授权后才能保存。关闭状态先配置
        executable（绝对路径）、args、timeoutMs 并保存；再由主机所有者在以下路径创建权限 0600 的
        JSON 文件，包含 fingerprint 和 host（主机名）。不能通过此面板授权。
      </Text>
      <Text selectable style={styles.text}>
        确认文件：{state.commandConfirmationPath}
        {"\n"}fingerprint：{state.commandFingerprint}
      </Text>
      <Text style={styles.muted}>
        该命令不经过 shell，通知 JSON 写入标准输入；仅运行于可信 daemon 主机。
      </Text>
      <Text style={styles.title}>最近投递诊断</Text>
      {receipt !== "" && <Text style={styles.text}>{receipt}</Text>}
      {state.deliveries.length === 0 && <Text style={styles.muted}>暂无投递记录</Text>}
      {state.deliveries.slice(0, 30).map((item) => (
        <View
          key={`${item.eventId}-${item.channel}-${item.at}-${item.attempts}`}
          style={styles.card}
        >
          <Text style={styles.text}>
            {item.channel}：{item.ok ? "接口已接收" : "未接收"} ·{" "}
            {new Date(item.at).toLocaleString()}
          </Text>
          <Text style={styles.muted}>
            {item.error ?? item.detail ?? ""} · {item.attempts} 次 · {item.durationMs} ms
          </Text>
        </View>
      ))}
      <Text style={styles.title}>能力边界</Text>
      <Text style={styles.muted}>
        离开门控只观察已打开本面板的客户端 AppState
        心跳；网页焦点不可可靠判断。未上报客户端不等于离线。
      </Text>
      {state.limitations.map((line) => (
        <Text key={line} style={styles.muted}>
          {line}
        </Text>
      ))}
    </ScrollView>
  );
}
