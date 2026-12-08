import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  ExternalSessionBindingView,
  ExternalSessionDescriptorView,
} from "@getpaseo/protocol/external-session/external-session-messages";
import { Button } from "@/components/ui/button";
import { EditingTextInput } from "@/components/ui/text-input";
import { useExternalSession } from "./use-external-session";

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[3], marginBottom: theme.spacing[6] },
  heading: { color: theme.colors.foreground, fontSize: 18, fontWeight: "600" },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2], alignItems: "center" },
  item: { gap: theme.spacing[1], marginBottom: theme.spacing[3] },
  input: { flex: 1, minWidth: 160 },
}));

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
    <View style={styles.item} testID={`external-session-session-${session.identity.pid}`}>
      <Text
        style={styles.text}
      >{`${session.identity.executable} · pid ${session.identity.pid}`}</Text>
      <Text style={styles.muted}>
        {`独占: ${session.exclusiveLease ? "是" : "否"} · 端点: ${session.identity.sourceEndpoint ?? "（无）"}`}
      </Text>
      <View style={styles.row}>
        <Button size="sm" disabled={pending} onPress={handleAttach}>
          接管
        </Button>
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
  onSend: (bindingId: string, input: string) => void;
}) {
  const [input, setInput] = useState("");
  const handleSend = useCallback(() => {
    if (!input.trim()) return;
    onSend(binding.bindingId, input);
    setInput("");
  }, [binding.bindingId, input, onSend]);
  const handleDetach = useCallback(
    () => onDetach(binding.bindingId),
    [binding.bindingId, onDetach],
  );

  return (
    <View style={styles.item} testID={`external-session-binding-${binding.bindingId}`}>
      <Text style={styles.text}>{`${binding.executable} · pid ${binding.pid}`}</Text>
      <Text style={styles.muted}>
        {`独占: ${binding.exclusiveLease ? "是" : "否"} · generation ${binding.generation} · cursor ${binding.cursor}`}
      </Text>
      {binding.exclusiveLease && (
        <View style={styles.row}>
          <EditingTextInput
            style={styles.input}
            value={input}
            onChangeText={setInput}
            placeholder="受控输入…"
            accessibilityLabel="受控输入"
          />
          <Button size="sm" disabled={sending} loading={sending} onPress={handleSend}>
            发送
          </Button>
        </View>
      )}
      <View style={styles.row}>
        <Button size="sm" variant="outline" disabled={detaching} onPress={handleDetach}>
          解除
        </Button>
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

  const handleAttach = useCallback(
    async (session: ExternalSessionDescriptorView) => {
      setNotice(null);
      try {
        const outcome = await attach({
          identity: session.identity,
          exclusiveLease: session.exclusiveLease,
          requireIsolation: false,
        });
        if (!outcome.ok) setNotice(`接管被拒绝：${outcome.reason}`);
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
        if (!outcome.ok) setNotice(`发送被拒绝：${outcome.reason}`);
      } catch {
        // actionError 已由 hook 记录，这里吞掉避免未处理拒绝。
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
          <Text accessibilityRole="alert" style={styles.text}>
            {view.message}
          </Text>
          <Button onPress={handleRefresh}>重试</Button>
        </View>
      );
    case "ready":
      return (
        <View testID="external-session-screen" style={styles.section}>
          <View style={styles.row}>
            <Text style={styles.heading}>外部会话</Text>
            <Button variant="outline" onPress={handleRefresh}>
              刷新
            </Button>
          </View>
          {actionError && (
            <Text accessibilityRole="alert" style={styles.text}>
              {actionError}
            </Text>
          )}
          {notice && (
            <Text accessibilityRole="alert" style={styles.text}>
              {notice}
            </Text>
          )}
          <View style={styles.section} testID="external-session-discover">
            <Text style={styles.heading}>可接管会话</Text>
            {view.sessions.length === 0 ? (
              <Text style={styles.muted}>未发现可接管的外部会话</Text>
            ) : (
              view.sessions.map((session) => (
                <SessionRow
                  key={session.identity.pid}
                  session={session}
                  pending={pending.has("attach")}
                  onAttach={handleAttach}
                />
              ))
            )}
          </View>
          <View style={styles.section} testID="external-session-bindings">
            <Text style={styles.heading}>当前绑定</Text>
            {view.bindings.length === 0 ? (
              <Text style={styles.muted}>暂无绑定</Text>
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
          </View>
        </View>
      );
  }
}
