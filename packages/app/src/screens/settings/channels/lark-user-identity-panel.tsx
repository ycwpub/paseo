/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Logout controls bind their current account; they have no memoized callback consumer. */
import { useState } from "react";
import { personalLayout } from "./lark-user-identity-layout";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { useHostFeature } from "@/runtime/host-features";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { useLarkUserIdentity } from "./use-lark-user-identity";
import type { LarkUserAccount } from "@getpaseo/protocol/channel/lark/user-identity";
import type { LarkTaskIdentity } from "@getpaseo/protocol/channel/lark/task-identity";

const accountStatuses: Record<LarkUserAccount["state"], string> = {
  disconnected: "已退出",
  idle: "待连接",
  connecting: "正在连接",
  connected: "已连接",
  reconnecting: "正在重连",
  expired: "登录已过期",
};

export function LarkUserIdentityPanel({
  serverId,
  onAdd,
  onCreateCommand,
}: {
  serverId: string;
  onAdd: () => void;
  onCreateCommand?: (identity: LarkTaskIdentity) => void;
}) {
  const supported = useHostFeature(serverId, "larkUserIdentity"),
    data = useLarkUserIdentity(serverId, supported);
  const [error, setError] = useState<string | null>(null);
  const commandsSupported = useHostFeature(serverId, "larkUserCommandTasks");
  if (!supported)
    return <Text style={settingsStyles.rowHint}>更新 Paseo daemon 后可使用用户身份替身。</Text>;
  const failed = (e: unknown) => setError(e instanceof Error ? e.message : "操作失败");
  return (
    <SettingsSection title={`个人账号（${data.accounts.length}）`}>
      <View style={personalLayout.section}>
        <Button
          disabled={!data.connected || data.busy}
          onPress={onAdd}
          testID="host-page-lark-add-personal-account"
        >
          添加个人账号
        </Button>
        <View style={settingsStyles.card}>
          {data.accounts.map((account, index) => (
            <View
              key={account.id}
              style={
                index > 0 ? [settingsStyles.row, settingsStyles.rowBorder] : settingsStyles.row
              }
            >
              <View style={settingsStyles.rowContent}>
                <Text style={settingsStyles.rowTitle}>{account.name}</Text>
                <Text style={settingsStyles.rowHint}>
                  {account.region === "feishu" ? "飞书" : "Lark"} · {accountStatuses[account.state]}
                </Text>
                {account.error ? (
                  <Text style={settingsStyles.rowError}>{account.error}</Text>
                ) : null}
              </View>
              {commandsSupported && onCreateCommand ? (
                <Button
                  variant="outline"
                  disabled={!data.connected || data.busy}
                  testID={`lark-personal-create-command-${account.id}`}
                  onPress={() => onCreateCommand({ type: "user", accountId: account.id })}
                >
                  新增指令任务
                </Button>
              ) : null}
              <Button
                variant="outline"
                disabled={data.busy || account.state === "disconnected"}
                onPress={() => {
                  setError(null);
                  void data.act({ op: "logout", accountId: account.id }).catch(failed);
                }}
              >
                退出 {account.name}
              </Button>
            </View>
          ))}
          {data.accounts.length === 0 ? (
            <View style={settingsStyles.row}>
              <Text style={settingsStyles.rowHint}>
                {data.loading ? "正在加载个人账号…" : "暂无个人账号。"}
              </Text>
            </View>
          ) : null}
        </View>
        {error || data.error ? (
          <Text style={settingsStyles.rowError}>{error ?? data.error?.message}</Text>
        ) : null}
      </View>
    </SettingsSection>
  );
}
