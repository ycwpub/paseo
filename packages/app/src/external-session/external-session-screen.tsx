import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  ExternalSessionBindingView,
  ExternalSessionDescriptorView,
  ExternalSessionProcessIdentity,
  ExternalSessionAttachOutcome,
  ExternalSessionSendOutcome,
} from "@getpaseo/protocol/external-session/external-session-messages";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { StatusBadge, type StatusBadgeVariant } from "@/components/ui/status-badge";
import { settingsStyles } from "@/styles/settings";
import { formatSystemDateTime } from "@/utils/system-clock";
import { useExternalSession } from "./use-external-session";

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[3] },
  title: { color: theme.colors.foreground, fontSize: theme.fontSize.base, fontWeight: "600" },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2], alignItems: "center" },
  item: { padding: theme.spacing[4], gap: theme.spacing[3] },
  content: { flex: 1, minWidth: 160, gap: theme.spacing[1] },
  empty: { padding: theme.spacing[4], gap: theme.spacing[1] },
  input: { flex: 1, minWidth: 160 },
}));

const rejectionMessages: Record<
  Extract<ExternalSessionAttachOutcome | ExternalSessionSendOutcome, { ok: false }>["reason"],
  string
> = {
  "invalid-identity": "进程信息无效，请刷新后重试",
  "invalid-options": "连接参数无效，请刷新后重试",
  "isolation-refused": "终端由多个进程共享，无法取得独占输入",
  limit: "连接数量已达上限，请先断开其他连接",
  "not-found": "连接已断开，请刷新后重新连接",
  "empty-input": "请输入要发送的内容",
  "shared-input-conflict": "终端由多个进程共享，仅可查看进程信息",
  "lease-expired": "连接已过期，请断开后重新连接",
  "stale-identity": "进程已结束或发生变化，请刷新后重新连接",
  "executable-replaced": "进程程序已变化，请刷新后重新连接",
  "endpoint-replaced": "终端已变化，请刷新后重新连接",
  "stale-generation": "连接状态已变化，请刷新后重试",
  "stale-cursor": "输入状态已变化，请刷新后重试",
  "endpoint-missing": "终端已不可用，请刷新后重新连接",
  "send-input-failed": "无法写入终端，请检查终端权限和进程状态",
};

function ProcessDetails({ identity }: { identity: ExternalSessionProcessIdentity }) {
  const name = identity.executable.split(/[\\/]/).pop() || identity.executable;
  return (
    <View style={styles.content}>
      <Text style={styles.title} numberOfLines={1}>
        {name}
      </Text>
      <Text style={styles.muted} numberOfLines={1}>
        {`终端：${identity.sourceEndpoint || "不可用"} · PID ${identity.pid}`}
      </Text>
      <Text style={styles.muted}>{`启动于 ${formatSystemDateTime(identity.startTime)}`}</Text>
    </View>
  );
}

function InputStatus({ writable, expired = false }: { writable: boolean; expired?: boolean }) {
  let variant: StatusBadgeVariant = "muted";
  let label = "仅查看进程信息";
  if (expired) {
    variant = "warning";
    label = "连接已过期";
  } else if (writable) {
    variant = "success";
    label = "可发送输入";
  }
  return <StatusBadge size="xs" variant={variant} label={label} />;
}

function SessionRow({
  session,
  pending,
  onAttach,
}: {
  session: ExternalSessionDescriptorView;
  pending: boolean;
  onAttach: (session: ExternalSessionDescriptorView) => void;
}) {
  const handleAttach = useCallback(() => onAttach(session), [onAttach, session]);
  return (
    <View style={settingsStyles.card} testID={`external-session-session-${session.identity.pid}`}>
      <View style={styles.item}>
        <View style={styles.row}>
          <ProcessDetails identity={session.identity} />
          <Button size="sm" disabled={pending} onPress={handleAttach}>
            连接
          </Button>
        </View>
        <View style={styles.row}>
          <InputStatus writable={session.exclusiveLease && !session.shared} />
        </View>
      </View>
    </View>
  );
}

function AttachedBindingRow({
  binding,
  sending,
  detaching,
  onDetach,
  onSend,
}: {
  binding: ExternalSessionBindingView;
  sending: boolean;
  detaching: boolean;
  onDetach: (bindingId: string) => void;
  onSend: (bindingId: string, input: string) => Promise<boolean>;
}) {
  const [input, setInput] = useState("");
  const [expired, setExpired] = useState(() => binding.leasedUntil <= Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function updateExpiry() {
      const remaining = binding.leasedUntil - Date.now();
      setExpired(remaining <= 0);
      if (remaining > 0) {
        timer = setTimeout(updateExpiry, Math.min(remaining, 2_147_483_647));
      }
    }
    updateExpiry();
    return () => clearTimeout(timer);
  }, [binding.leasedUntil]);
  const writable =
    binding.exclusiveLease && !binding.shared && Boolean(binding.sourceEndpoint) && !expired;
  const handleSend = useCallback(async () => {
    if (!input.trim() || sending || !writable) return;
    if (await onSend(binding.bindingId, input)) {
      setInput((current) => (current === input ? "" : current));
    }
  }, [binding.bindingId, input, onSend, sending, writable]);
  const handleDetach = useCallback(
    () => onDetach(binding.bindingId),
    [binding.bindingId, onDetach],
  );

  return (
    <View style={settingsStyles.card} testID={`external-session-binding-${binding.bindingId}`}>
      <View style={styles.item}>
        <View style={styles.row}>
          <ProcessDetails identity={binding} />
          <Button
            size="sm"
            variant="outline"
            disabled={detaching || sending}
            onPress={handleDetach}
          >
            断开
          </Button>
        </View>
        <View style={styles.row}>
          <InputStatus writable={writable} expired={expired} />
        </View>
        {writable && (
          <View style={styles.row}>
            <FormTextInput
              style={styles.input}
              value={input}
              onChangeText={setInput}
              placeholder="输入要发送到终端的内容"
              accessibilityLabel="终端输入"
              editable={!sending && !detaching}
            />
            <Button
              size="sm"
              disabled={sending || detaching || !input.trim()}
              loading={sending}
              onPress={handleSend}
            >
              发送
            </Button>
          </View>
        )}
        {expired && <Text style={styles.muted}>断开后重新连接以恢复输入。</Text>}
      </View>
    </View>
  );
}

export function ExternalSessionScreen({ serverId }: { serverId: string }) {
  const { view, refresh, pending, actionError, attach, detach, send } =
    useExternalSession(serverId);
  const [notice, setNotice] = useState<string | null>(null);

  const handleRefresh = useCallback(() => {
    void refresh();
  }, [refresh]);
  const isRefreshing = view.kind === "ready" && view.isRefreshing;
  const refreshButton = useMemo(
    () => (
      <Button
        size="sm"
        variant="outline"
        loading={isRefreshing}
        disabled={isRefreshing}
        onPress={handleRefresh}
      >
        刷新
      </Button>
    ),
    [handleRefresh, isRefreshing],
  );

  const handleAttach = useCallback(
    async (session: ExternalSessionDescriptorView) => {
      setNotice(null);
      try {
        const outcome = await attach({
          identity: session.identity,
          exclusiveLease: session.exclusiveLease,
          requireIsolation: session.exclusiveLease && !session.shared,
        });
        if (!outcome.ok) setNotice(rejectionMessages[outcome.reason]);
      } catch {
        // actionError 已由 hook 记录，这里吞掉避免未处理拒绝。
      }
    },
    [attach],
  );

  const handleDetach = useCallback(
    (bindingId: string) => {
      setNotice(null);
      detach(bindingId).catch(() => undefined);
    },
    [detach],
  );

  const handleSend = useCallback(
    async (bindingId: string, input: string) => {
      setNotice(null);
      try {
        const outcome = await send({ bindingId, input });
        if (!outcome.ok) {
          setNotice(rejectionMessages[outcome.reason]);
          return false;
        }
        return true;
      } catch {
        // actionError 已由 hook 记录，这里吞掉避免未处理拒绝。
        return false;
      }
    },
    [send],
  );

  switch (view.kind) {
    case "unsupported":
      return (
        <Text style={styles.muted}>当前主机不支持外部会话 (externalSession)，请升级 daemon。</Text>
      );
    case "offline":
      return <Text style={styles.muted}>主机未连接，请连接后重试。</Text>;
    case "loading":
      return <Text style={styles.muted}>正在加载外部会话…</Text>;
    case "error":
      return (
        <View style={styles.section}>
          <Alert variant="error" description={view.message} />
          <Button onPress={handleRefresh}>重试</Button>
        </View>
      );
    case "ready": {
      const sessions = availableSessions(view.sessions, view.bindings);
      return (
        <View testID="external-session-screen" style={styles.section}>
          {(actionError || notice) && <Alert variant="error" description={actionError || notice} />}
          <SettingsSection
            title="可连接的终端"
            info="仅显示有终端端点的外部进程。共享终端连接后仅查看进程信息；拥有独占输入的终端可发送内容。"
            trailing={refreshButton}
            testID="external-session-discover"
          >
            {sessions.length === 0 ? (
              <View style={settingsStyles.card}>
                <View style={styles.empty}>
                  <Text style={styles.muted}>未发现外部终端会话</Text>
                  <Text style={styles.muted}>
                    在此主机的终端中启动程序后刷新，已连接的进程显示在下方。
                  </Text>
                </View>
              </View>
            ) : (
              sessions.map((session) => (
                <SessionRow
                  key={`${session.identity.pid}:${session.identity.startTime}`}
                  session={session}
                  pending={pending.has("attach")}
                  onAttach={handleAttach}
                />
              ))
            )}
          </SettingsSection>
          <SettingsSection
            title="已连接"
            info="断开只移除 Paseo 的连接，不会终止外部进程。此页面展示进程信息，不展示终端输出。"
            testID="external-session-bindings"
            flush
          >
            {view.bindings.length === 0 ? (
              <View style={settingsStyles.card}>
                <View style={styles.empty}>
                  <Text style={styles.muted}>暂无已连接的终端</Text>
                </View>
              </View>
            ) : (
              view.bindings.map((binding) => (
                <AttachedBindingRow
                  key={binding.bindingId}
                  binding={binding}
                  sending={pending.has(`send:${binding.bindingId}`)}
                  detaching={pending.has(`detach:${binding.bindingId}`)}
                  onDetach={handleDetach}
                  onSend={handleSend}
                />
              ))
            )}
          </SettingsSection>
        </View>
      );
    }
  }
}

function availableSessions(
  sessions: ExternalSessionDescriptorView[],
  bindings: ExternalSessionBindingView[],
) {
  const connected = new Set(bindings.map((binding) => `${binding.pid}:${binding.startTime}`));
  return sessions
    .filter(
      ({ identity }) =>
        Number.isInteger(identity.pid) &&
        identity.pid > 1 &&
        Number.isInteger(identity.startTime) &&
        identity.startTime > 0 &&
        identity.executable.trim().length > 0 &&
        Boolean(identity.sourceEndpoint?.trim()) &&
        !connected.has(`${identity.pid}:${identity.startTime}`),
    )
    .sort((a, b) => b.identity.startTime - a.identity.startTime);
}
