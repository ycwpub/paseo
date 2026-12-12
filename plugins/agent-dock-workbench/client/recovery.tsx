import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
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
import { useRpc, useSubscription, type PluginScreenProps } from "@getpaseo/plugin/client";
import {
  recoveryAudit,
  recoveryChanged,
  recoveryDecide,
  recoveryGet,
  recoverySave,
  type RecoveryRecord,
} from "../shared/recovery.js";

const statuses: Record<RecoveryRecord["status"], string> = {
  pending_confirm: "等待确认",
  scheduled: "等待自动续跑",
  dispatching: "发送中",
  resumed: "续跑请求已接收",
  dismissed: "已人工放弃",
  skipped: "已跳过",
};

function RecoveryButton({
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
const reasons: Record<string, string> = {
  stale: "已超出恢复时间窗",
  max_attempts: "已达到续跑次数上限",
  internal_owner: "由其他工作流拥有的任务",
  prompt_unavailable: "原始请求不可用",
  mode_off: "恢复已关闭",
  dispatch_uncertain: "发送回执不确定，需人工查看会话",
  dispatch_failed_or_uncertain: "发送失败或结果不确定，未自动重试",
  superseded: "已有新任务或正在运行，不打断人类任务",
  agent_unavailable: "会话不可用",
  ownership_changed: "工作区所有权变化",
  agent_failed: "会话处于错误状态",
  outcome_received: "已收到原任务结束结果",
  history_unavailable: "历史读取不完整",
  prerequisite_unavailable: "无法核验续跑前置条件",
  agent_closed: "会话已关闭",
  agent_archived: "会话已归档",
  plugin_stopped: "插件已停止",
};

function describeDecision(record: RecoveryRecord | undefined): string {
  if (!record) return "未续跑：记录不可用";
  if (record.status === "resumed") return "续跑请求已接收，执行结果请查看会话";
  if (record.reason) return `未续跑：${reasons[record.reason] ?? record.reason}`;
  return `未续跑：${statuses[record.status]}`;
}

export function RecoveryPanel({ theme, layout, host, navigation }: PluginScreenProps) {
  const get = useRpc(recoveryGet);
  const save = useRpc(recoverySave);
  const audit = useRpc(recoveryAudit);
  const decide = useRpc(recoveryDecide);
  const cache = useQueryClient();
  const key = useMemo(() => ["agent-dock-recovery", host.id], [host.id]);
  const query = useQuery({ queryKey: key, queryFn: () => get({}) });
  const subscription = useSubscription(recoveryChanged, {}, (snapshot) =>
    cache.setQueryData(key, snapshot),
  );
  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const editDraft = useCallback((text: string) => {
    setDraft(text);
    setDirty(true);
  }, []);
  const [receipt, setReceipt] = useState("");
  useEffect(() => {
    if (query.data && !dirty) setDraft(JSON.stringify(query.data.config, null, 2));
  }, [query.data, dirty]);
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
          minHeight: 140,
          color: theme.colors.foreground,
          borderWidth: 1,
          borderColor: theme.colors.foregroundMuted,
          padding: 12,
          borderRadius: 6,
          textAlignVertical: "top",
        },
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
      <RecoveryButton
        label={label}
        run={run}
        pending={action.isPending}
        style={styles.button}
        textStyle={styles.text}
      />
    ),
    [action.isPending, styles],
  );
  const resume = (record: RecoveryRecord) =>
    action.mutate(async () => {
      const result = await decide({ id: record.id, action: "resume" });
      return describeDecision(result.records.find((item) => item.id === record.id));
    });
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.title}>断点恢复审计</Text>
      <Text style={styles.muted}>
        主机：{host.label}；{subscription.status === "live" ? "实时连接" : "实时连接未就绪"}
      </Text>
      {query.isPending && <Text style={styles.muted}>正在读取持久化账本</Text>}
      {(query.error || action.error || subscription.status === "error") && (
        <Text accessibilityRole="alert" style={styles.text}>
          {query.error?.message ??
            action.error?.message ??
            (subscription.status === "error" ? subscription.error.message : "")}
        </Text>
      )}
      {query.data?.auditError && (
        <Text accessibilityRole="alert" style={styles.text}>
          {query.data.auditError}
        </Text>
      )}
      <Text style={styles.muted}>
        仅审计插件已观察并持久化的未结束轮次，不猜测历史任务。续跑先核验工作区、会话状态、待审批、队列和新任务，再通过真实
        Agent.send 排队发送自检指令。
      </Text>
      <View style={styles.row}>
        {(
          [
            ["auto", "自动续跑"],
            ["confirm", "人工确认"],
            ["off", "关闭恢复"],
          ] as const
        ).map(([mode, label]) => (
          <View key={mode}>
            {button(`${label}${query.data?.config.mode === mode ? "（当前）" : ""}`, () =>
              action.mutate(async () => {
                await save({ mode });
                return "恢复模式已保存";
              }),
            )}
          </View>
        ))}
      </View>
      <Text style={styles.muted}>
        windowMinutes：恢复时间窗（分钟）；maxAttempts：同一恢复链上限
        1–3；staggerMs：自动续跑错峰间隔（毫秒）。
      </Text>
      <TextInput
        accessibilityLabel="恢复配置 JSON"
        autoCapitalize="none"
        autoCorrect={false}
        multiline
        value={draft}
        onChangeText={editDraft}
        style={styles.input}
      />
      <View style={styles.row}>
        {button("保存配置", () =>
          action.mutate(async () => {
            await save(JSON.parse(draft));
            setDirty(false);
            return "配置已持久化";
          }),
        )}
        {button("重新审计", () =>
          action.mutate(async () => {
            await audit({});
            return "审计完成，请核对记录；不代表续跑完成";
          }),
        )}
        {button("刷新", () => {
          void query.refetch();
        })}
      </View>
      {receipt !== "" && <Text style={styles.text}>{receipt}</Text>}
      {query.data?.records.length === 0 && (
        <Text style={styles.muted}>没有符合账本审计条件的中断任务</Text>
      )}
      {query.data?.records.map((record) => (
        <View key={record.id} style={styles.card}>
          <Text style={styles.text}>
            {statuses[record.status]} · 恢复链尝试 {record.attempt + 1}/
            {query.data?.config.maxAttempts}
          </Text>
          <Text selectable style={styles.muted}>
            会话 {record.agentId} · 轮次 {record.turnId}
            {"\n"}中断于 {new Date(record.interruptedAt).toLocaleString()}
            {"\n"}
            {record.reason ? (reasons[record.reason] ?? record.reason) : ""}
            {record.decision ? ` · ${record.decision === "human" ? "人工决定" : "自动决定"}` : ""}
          </Text>
          <Text style={styles.text} numberOfLines={6}>
            {record.prompt || "原始请求不可用"}
          </Text>
          <View style={styles.row}>
            {navigation &&
              button("查看会话", () => navigation.openAgent({ agentId: record.agentId }))}
            {(record.status === "pending_confirm" || record.status === "scheduled") && (
              <>
                {button("确认续跑", () => resume(record))}
                {button("放弃恢复", () =>
                  action.mutate(async () => {
                    await decide({ id: record.id, action: "dismiss" });
                    return "人工决定已保存";
                  }),
                )}
              </>
            )}
          </View>
        </View>
      ))}
      <Text style={styles.title}>能力边界</Text>
      {query.data?.limitations.map((line) => (
        <Text key={line} style={styles.muted}>
          {line}
        </Text>
      ))}
    </ScrollView>
  );
}
