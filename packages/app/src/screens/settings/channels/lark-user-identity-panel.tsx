/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Local controls bind the current account, mode and form; they have no memoized callback consumer. */
import { useState } from "react";
import { personalLayout } from "./lark-user-identity-layout";
import { Text, View } from "react-native";
import type { LarkUserMode, LarkUserChat } from "@getpaseo/protocol/channel/lark/user-identity";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useHostFeature } from "@/runtime/host-features";
import { settingsStyles } from "@/styles/settings";
import { useLarkUserIdentity } from "./use-lark-user-identity";
import { LarkUserAccountCard } from "./lark-user-account-card";
import { LarkUserModeEditor } from "./lark-user-mode-editor";
import { LarkUserTaskList } from "./lark-user-task-list";

export function LarkUserIdentityPanel({ serverId }: { serverId: string }) {
  const supported = useHostFeature(serverId, "larkUserIdentity"),
    data = useLarkUserIdentity(serverId, supported);
  const [editing, setEditing] = useState<LarkUserMode | "new" | null>(null),
    [taskMode, setTaskMode] = useState<LarkUserMode | null>(null);
  const [chats, setChats] = useState<LarkUserChat[]>([]),
    [error, setError] = useState<string | null>(null);
  if (!supported)
    return <Text style={settingsStyles.rowHint}>更新 Paseo daemon 后可使用用户身份替身。</Text>;
  const failed = (e: unknown) => setError(e instanceof Error ? e.message : "操作失败");
  if (taskMode)
    return (
      <LarkUserTaskList
        mode={taskMode}
        request={data.request}
        act={data.act}
        onClose={() => setTaskMode(null)}
      />
    );
  if (editing)
    return (
      <View style={personalLayout.section}>
        <LarkUserModeEditor
          serverId={serverId}
          mode={editing === "new" ? null : editing}
          accounts={data.accounts}
          busy={data.busy}
          chats={chats}
          onLoadChats={(accountId) => {
            setChats([]);
            void data
              .request({ op: "chats", accountId })
              .then((r) => setChats(r.chats ?? []))
              .catch(failed);
          }}
          onSave={async (mode) => {
            await data.act({
              op: "save",
              modeId: editing === "new" ? undefined : editing.id,
              mode,
            });
            setEditing(null);
          }}
          onCancel={() => setEditing(null)}
        />
        {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
      </View>
    );
  return (
    <View style={personalLayout.spaced}>
      <LarkUserAccountCard
        accounts={data.accounts}
        act={data.act}
        request={data.request}
        busy={data.busy}
      />
      <Button
        disabled={!data.connected || data.busy}
        onPress={() => {
          setError(null);
          setChats([]);
          setEditing("new");
        }}
      >
        创建用户身份替身
      </Button>
      {data.modes.map((mode) => (
        <View key={mode.id} style={personalLayout.fields}>
          <Text style={settingsStyles.rowTitle}>
            {mode.name} · {data.accounts.find((a) => a.id === mode.accountId)?.name ?? "个人账号"} ·{" "}
            {mode.sendMode === "auto" ? "自动发送" : "待审核"}
          </Text>
          <Switch
            value={mode.enabled}
            disabled={data.busy}
            accessibilityLabel={`启用 ${mode.name}`}
            onValueChange={(enabled) =>
              void data.act({ op: "set_enabled", modeId: mode.id, enabled }).catch(failed)
            }
          />
          <View style={personalLayout.actions}>
            <Button
              variant="outline"
              onPress={() => {
                setChats([]);
                setError(null);
                setEditing(mode);
              }}
            >
              编辑 {mode.name}
            </Button>
            <Button variant="outline" onPress={() => setTaskMode(mode)}>
              任务 {mode.name}
            </Button>
            <Button
              variant="outline"
              disabled={data.busy}
              onPress={() => void data.act({ op: "delete", modeId: mode.id }).catch(failed)}
            >
              删除 {mode.name}
            </Button>
          </View>
        </View>
      ))}
      {error || data.error ? (
        <Text style={settingsStyles.rowError}>{error ?? data.error?.message}</Text>
      ) : null}
      {data.loading ? <Text style={settingsStyles.rowHint}>正在加载用户身份配置…</Text> : null}
    </View>
  );
}
