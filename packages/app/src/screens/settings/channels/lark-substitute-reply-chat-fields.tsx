import { useCallback, useRef } from "react";
import { Text, View } from "react-native";
import type { LarkDirectoryChat, LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import type { LarkTaskReplyChatBinding } from "@getpaseo/protocol/channel/lark/task-identity";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
import { LarkChatDirectoryField } from "./lark-directory-fields";
import { taskFormIdentities } from "./lark-task-identity-form";

type IdentityForm = Parameters<typeof taskFormIdentities>[0];

interface ReplyChatRowProps {
  entry: LarkTaskReplyChatBinding;
  index: number;
  appId: string;
  chats: readonly LarkDirectoryChat[];
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  disabled?: boolean;
  onUpdate: (index: number, patch: Partial<LarkTaskReplyChatBinding>) => void;
  onRemove: (index: number) => void;
}

function ReplyChatRow({
  entry,
  index,
  appId,
  chats,
  resolveChats,
  disabled,
  onUpdate,
  onRemove,
}: ReplyChatRowProps) {
  const changeSource = useCallback(
    (sourceChatId: string) => onUpdate(index, { sourceChatId: sourceChatId.trim() }),
    [index, onUpdate],
  );
  const changeDestination = useCallback(
    (destinationChatId: string) => onUpdate(index, { destinationChatId }),
    [index, onUpdate],
  );
  const remove = useCallback(() => onRemove(index), [index, onRemove]);
  return (
    <View style={settingsStyles.card}>
      <Field label={`原会话 ID ${index + 1}`}>
        <FormTextInput
          value={entry.sourceChatId}
          onChangeText={changeSource}
          placeholder="用户账号的数字会话 ID"
          editable={!disabled}
        />
      </Field>
      <LarkChatDirectoryField
        label={`机器人回答群 ${index + 1}`}
        appId={appId}
        chatId={entry.destinationChatId}
        chats={chats}
        resolveChats={resolveChats}
        disabled={disabled || !appId}
        onChange={changeDestination}
      />
      <Button variant="ghost" size="sm" disabled={disabled} onPress={remove}>
        删除映射 {index + 1}
      </Button>
    </View>
  );
}

function bindingKey(
  keys: WeakMap<LarkTaskReplyChatBinding, string>,
  entry: LarkTaskReplyChatBinding,
): string {
  let key = keys.get(entry);
  if (!key) {
    key = crypto.randomUUID();
    keys.set(entry, key);
  }
  return key;
}

export function LarkSubstituteReplyChatFields<T extends IdentityForm>({
  form,
  bots,
  chats,
  resolveChats,
  disabled,
  onChange,
}: {
  form: T;
  bots: readonly LarkChannelBotStatus[];
  chats: readonly LarkDirectoryChat[];
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  disabled?: boolean;
  onChange: (form: T) => void;
}) {
  const { read, reply } = taskFormIdentities(form, true);
  const keys = useRef(new WeakMap<LarkTaskReplyChatBinding, string>());
  const bot = bots.find((candidate) => reply.type === "bot" && candidate.id === reply.botId);
  const bindings = form.replyChatBindings ?? [];
  const update = useCallback(
    (index: number, patch: Partial<LarkTaskReplyChatBinding>) =>
      onChange({
        ...form,
        replyChatBindings: (form.replyChatBindings ?? []).map((entry, position) => {
          if (position !== index) return entry;
          const next = Object.assign({}, entry, patch, {
            readIdentity: read,
            replyIdentity: reply,
          });
          keys.current.set(next, bindingKey(keys.current, entry));
          return next;
        }),
      }),
    [form, onChange, read, reply],
  );
  const remove = useCallback(
    (index: number) =>
      onChange({
        ...form,
        replyChatBindings: (form.replyChatBindings ?? []).filter(
          (_, position) => position !== index,
        ),
      }),
    [form, onChange],
  );
  const add = useCallback(
    () =>
      onChange({
        ...form,
        replyChatBindings: (form.replyChatBindings ?? []).concat({
          sourceChatId: "",
          destinationChatId: "",
          readIdentity: read,
          replyIdentity: reply,
        }),
      }),
    [form, onChange, read, reply],
  );
  if (read.type !== "user" || reply.type !== "bot") return null;
  return (
    <View style={settingsStyles.card}>
      <Text style={settingsStyles.rowTitle}>回答会话映射</Text>
      <Text style={settingsStyles.rowHint}>
        填写用户账号的原会话数字
        ID，并选择机器人可访问的回答群。机器人须已加入该群；未映射的消息会明确报错。
      </Text>
      {bindings.map((entry, index) => (
        <ReplyChatRow
          key={bindingKey(keys.current, entry)}
          entry={entry}
          index={index}
          appId={bot?.appId ?? ""}
          chats={chats}
          resolveChats={resolveChats}
          disabled={disabled}
          onUpdate={update}
          onRemove={remove}
        />
      ))}
      <Button
        variant="outline"
        size="sm"
        disabled={disabled || bindings.length >= 200}
        onPress={add}
      >
        添加映射
      </Button>
    </View>
  );
}
