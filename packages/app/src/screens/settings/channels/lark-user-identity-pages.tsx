import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import type {
  LarkUserChat,
  LarkUserMode,
  LarkUserModeInput,
} from "@getpaseo/protocol/channel/lark/user-identity";
import { useHostFeature } from "@/runtime/host-features";
import { settingsStyles } from "@/styles/settings";
import { personalLayout } from "./lark-user-identity-layout";
import { useLarkUserIdentity } from "./use-lark-user-identity";
import { LarkUserAccountCard } from "./lark-user-account-card";
import { LarkUserModeEditor } from "./lark-user-mode-editor";
import { LarkUserTaskList } from "./lark-user-task-list";
import { LarkUserChatDirectory } from "./lark-user-chat-directory";
const hidden = { display: "none" as const };

export function LarkUserAccountAddPage({
  serverId,
  onDone,
}: {
  serverId: string;
  onDone: () => void;
}) {
  const supported = useHostFeature(serverId, "larkUserIdentity");
  const data = useLarkUserIdentity(serverId, supported);
  if (!supported)
    return <Text style={settingsStyles.rowHint}>更新 Paseo daemon 后可使用用户身份替身。</Text>;
  return (
    <LarkUserAccountCard
      act={data.act}
      request={data.request}
      busy={data.busy || !data.connected}
      onConnected={onDone}
    />
  );
}

export function LarkUserModeEditorPage({
  serverId,
  mode,
  onSaved,
  onCancel,
  onChatDirectoryChange,
}: {
  serverId: string;
  mode: LarkUserMode | null;
  onSaved: () => void;
  onCancel: () => void;
  onChatDirectoryChange?: (onBack: (() => void) | null) => void;
}) {
  const supported = useHostFeature(serverId, "larkUserIdentity");
  const data = useLarkUserIdentity(serverId, supported);
  const [chats, setChats] = useState<LarkUserChat[]>([]);
  const [directoryAccount, setDirectoryAccount] = useState<string | null>(null);
  const { request, act } = data;
  const closeDirectory = useCallback(() => {
    setDirectoryAccount(null);
    onChatDirectoryChange?.(null);
  }, [onChatDirectoryChange]);
  const loadChats = useCallback(
    (accountId: string) => {
      setDirectoryAccount(accountId);
      onChatDirectoryChange?.(closeDirectory);
    },
    [closeDirectory, onChatDirectoryChange],
  );
  const save = useCallback(
    async (input: LarkUserModeInput) => {
      await act({ op: "save", modeId: mode?.id, mode: input });
      onSaved();
    },
    [act, mode?.id, onSaved],
  );
  if (!supported)
    return <Text style={settingsStyles.rowHint}>更新 Paseo daemon 后可使用用户身份替身。</Text>;
  if (data.loading) return <Text style={settingsStyles.rowHint}>正在加载个人账号…</Text>;
  return (
    <View style={personalLayout.section}>
      {directoryAccount ? (
        <LarkUserChatDirectory
          key={directoryAccount}
          accountId={directoryAccount}
          accountName={
            data.accounts.find((account) => account.id === directoryAccount)?.name ?? "个人账号"
          }
          request={request}
          connected={data.connected}
          onLoaded={setChats}
          onBack={closeDirectory}
        />
      ) : null}
      <View style={directoryAccount ? hidden : personalLayout.section}>
        {data.accounts.length === 0 ? (
          <Text style={settingsStyles.rowHint}>请先返回个人账号列表，添加并登录账号。</Text>
        ) : null}
        <LarkUserModeEditor
          serverId={serverId}
          mode={mode}
          accounts={data.accounts}
          chats={chats}
          busy={data.busy || !data.connected}
          onLoadChats={loadChats}
          onSave={save}
          onCancel={onCancel}
        />
        {data.error ? <Text style={settingsStyles.rowError}>{data.error.message}</Text> : null}
      </View>
    </View>
  );
}

export function LarkUserTasksPage({
  serverId,
  mode,
  onBack,
}: {
  serverId: string;
  mode: LarkUserMode | null;
  onBack: () => void;
}) {
  const supported = useHostFeature(serverId, "larkUserIdentity");
  const unified = useHostFeature(serverId, "larkUnifiedTasks");
  const data = useLarkUserIdentity(serverId, supported);
  if (!supported)
    return <Text style={settingsStyles.rowHint}>更新 Paseo daemon 后可使用用户身份替身。</Text>;
  if (!mode) return <Text style={settingsStyles.rowHint}>未找到替身模式。</Text>;
  if (!unified)
    return <Text style={settingsStyles.rowHint}>更新 Paseo daemon 后可使用统一任务管理。</Text>;
  return (
    <LarkUserTaskList
      mode={mode}
      serverId={serverId}
      request={data.request}
      act={data.act}
      onClose={onBack}
    />
  );
}
