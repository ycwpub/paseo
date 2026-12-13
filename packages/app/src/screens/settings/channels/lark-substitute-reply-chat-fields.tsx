import { Text, View } from "react-native";
import type { LarkDirectoryChat, LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import { settingsStyles } from "@/styles/settings";
import { taskFormIdentities } from "./lark-task-identity-form";

type IdentityForm = Parameters<typeof taskFormIdentities>[0];

export function LarkSubstituteReplyChatFields<T extends IdentityForm>({
  form,
}: {
  form: T;
  bots: readonly LarkChannelBotStatus[];
  chats: readonly LarkDirectoryChat[];
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  disabled?: boolean;
  onChange: (form: T) => void;
}) {
  const { read, reply } = taskFormIdentities(form, true);
  if (read.type !== "user" || reply.type !== "bot") return null;
  return (
    <View style={settingsStyles.card}>
      <Text style={settingsStyles.rowTitle}>机器人自动回答</Text>
      <Text style={settingsStyles.rowHint}>
        群消息在原群回答，机器人不在群内时自动邀请入群。私聊自动创建或复用替身群，转发原消息并回答，无需配置会话映射。
      </Text>
      <Text style={settingsStyles.rowHint}>
        请使用读取消息的个人账号完成回答机器人的飞书用户 OAuth
        授权。先审核后发送时，确认发送后才入群或创建替身群。
      </Text>
    </View>
  );
}
