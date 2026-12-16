import { useCallback } from "react";
import type {
  LarkChannelBotStatus,
  LarkDirectory,
  LarkDirectoryChat,
  LarkDirectoryUser,
} from "@getpaseo/protocol/messages";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { LarkChatDirectoryField, LarkUserDirectoryField } from "./lark-directory-fields";
import { LarkUserOAuthErrorAction } from "./lark-user-oauth-error-action";

const EMPTY_USERS: LarkDirectoryUser[] = [];
const EMPTY_CHATS: LarkDirectoryChat[] = [];

export function LarkReminderAudienceFields({
  serverId,
  directorySupported,
  selectedBot,
  accountId,
  directory,
  chatId,
  targetOpenIds,
  rawTargetOpenIds,
  onChatIdChange,
  onTargetOpenIdsChange,
  onRawTargetOpenIdsChange,
  resolveDirectoryUsers,
  resolveDirectoryChats,
}: {
  serverId: string;
  directorySupported: boolean;
  selectedBot: LarkChannelBotStatus | null;
  accountId?: string | null;
  directory: LarkDirectory | null;
  chatId: string;
  targetOpenIds: string[];
  rawTargetOpenIds: string;
  onChatIdChange: (value: string) => void;
  onTargetOpenIdsChange: (value: string[]) => void;
  onRawTargetOpenIdsChange: (value: string) => void;
  resolveDirectoryUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  resolveDirectoryChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
}) {
  const selectedAppId = accountId ?? selectedBot?.appId ?? "";
  const renderOAuthErrorAction = useCallback(
    (message: string, clearError: () => void) =>
      selectedAppId && !accountId ? (
        <LarkUserOAuthErrorAction
          serverId={serverId}
          appId={selectedAppId}
          errorMessage={message}
          onAuthorized={clearError}
        />
      ) : null,
    [selectedAppId, serverId, accountId],
  );

  if (!directorySupported) {
    return (
      <>
        <Field label="群标识" hint="填写 oc_xxx；更新 Paseo daemon 后可通过群名称查询。">
          <FormTextInput value={chatId} onChangeText={onChatIdChange} placeholder="oc_xxxxxxxxxx" />
        </Field>
        <Field label="被提醒人 Open ID" hint="更新 Paseo daemon 后可通过用户邮箱查询 Open ID。">
          <FormTextInput
            value={rawTargetOpenIds}
            onChangeText={onRawTargetOpenIdsChange}
            placeholder="ou_xxx, ou_yyy"
            multiline
          />
        </Field>
      </>
    );
  }
  return (
    <>
      <LarkChatDirectoryField
        label="提醒群聊"
        hint={
          accountId
            ? "从该个人账号的群聊目录选择；账号必须已加入该群。"
            : "通过群名称或 oc_xxx 查询；机器人或授权用户必须已加入该群。"
        }
        appId={selectedAppId}
        chatId={chatId}
        chats={directory?.chats ?? EMPTY_CHATS}
        onChange={onChatIdChange}
        resolveChats={resolveDirectoryChats}
        renderErrorAction={renderOAuthErrorAction}
        disabled={!selectedAppId}
      />
      <LarkUserDirectoryField
        label="被提醒人"
        hint={
          accountId
            ? "按姓名、邮箱或数字用户 ID 查询；任一人回复即停止。"
            : "仅从 Paseo 本地通讯录按用户名、邮箱或 ou_xxx 搜索选择；任一人回复即停止。"
        }
        appId={selectedAppId}
        openIds={targetOpenIds}
        users={directory?.users ?? EMPTY_USERS}
        onChange={onTargetOpenIdsChange}
        resolveUsers={resolveDirectoryUsers}
        renderErrorAction={renderOAuthErrorAction}
        disabled={!selectedAppId}
        multiple
        localOnly={!accountId}
      />
    </>
  );
}
