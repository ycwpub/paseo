import { useCallback, useId, useMemo, useRef } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import type { LarkUserAccount } from "@getpaseo/protocol/channel/lark/user-identity";
import {
  larkTaskIdentityKey,
  type LarkTaskIdentity,
  type LarkTaskReplyChatBinding,
} from "@getpaseo/protocol/channel/lark/task-identity";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
import {
  taskFormIdentities,
  switchTaskReadIdentity,
  type LarkTaskIdentityForm,
} from "./lark-task-identity-form";

type IdentityForm = Parameters<typeof taskFormIdentities>[0];
const styles = StyleSheet.create({ fields: { gap: 12 }, mappings: { gap: 8 } });
const replyOptions: SelectFieldOption<"direct" | "quote" | "thread">[] = [
  { id: "direct", value: "direct", label: "直接回复" },
  { id: "quote", value: "quote", label: "引用回复" },
  { id: "thread", value: "thread", label: "话题回复" },
];
const sendOptions: SelectFieldOption<"auto" | "review">[] = [
  { id: "auto", value: "auto", label: "自动发送" },
  { id: "review", value: "review", label: "先审核后发送" },
];

interface IdentityOption {
  id: string;
  value: string;
  label: string;
  description?: string;
  identity: LarkTaskIdentity;
}

function IdentitySelector({
  kind,
  identity,
  options,
  disabled,
  onSelect,
}: {
  kind: "read" | "reply";
  identity: LarkTaskIdentity;
  options: IdentityOption[];
  disabled?: boolean;
  onSelect: (kind: "read" | "reply", identity: LarkTaskIdentity) => void;
}) {
  const key = larkTaskIdentityKey(identity);
  const selected = useMemo(
    () => options.find((option) => option.value === key) ?? { label: key },
    [options, key],
  );
  const handleChange = useCallback(
    (value: string) => {
      const next = options.find((option) => option.value === value)?.identity;
      if (next) onSelect(kind, next);
    },
    [kind, options, onSelect],
  );
  return (
    <SelectField
      label={kind === "read" ? "读取身份" : "回答身份"}
      value={key}
      selectedDisplay={selected}
      options={options}
      disabled={disabled}
      onChange={handleChange}
      placeholder="选择身份"
      emptyText="请先添加机器人或连接个人账号"
    />
  );
}

function MappingRow({
  entry,
  index,
  disabled,
  onUpdate,
  onRemove,
}: {
  entry: LarkTaskReplyChatBinding;
  index: number;
  disabled?: boolean;
  onUpdate: (index: number, field: "sourceChatId" | "destinationChatId", value: string) => void;
  onRemove: (index: number) => void;
}) {
  const updateSource = useCallback(
    (value: string) => onUpdate(index, "sourceChatId", value),
    [index, onUpdate],
  );
  const updateDestination = useCallback(
    (value: string) => onUpdate(index, "destinationChatId", value),
    [index, onUpdate],
  );
  const remove = useCallback(() => onRemove(index), [index, onRemove]);
  return (
    <View style={styles.mappings}>
      <Field label={`原会话 ID ${index + 1}`}>
        <FormTextInput
          accessibilityLabel={`原会话 ID ${index + 1}`}
          value={entry.sourceChatId}
          editable={!disabled}
          onChangeText={updateSource}
        />
      </Field>
      <Field label={`回答会话 ID ${index + 1}`}>
        <FormTextInput
          accessibilityLabel={`回答会话 ID ${index + 1}`}
          value={entry.destinationChatId}
          editable={!disabled}
          onChangeText={updateDestination}
        />
      </Field>
      <Button variant="outline" disabled={disabled} onPress={remove}>
        删除映射
      </Button>
    </View>
  );
}

export function LarkTaskIdentityFields<T extends IdentityForm>({
  form,
  bots,
  accounts,
  disabled,
  onChange,
}: {
  form: T;
  bots: readonly LarkChannelBotStatus[];
  accounts: readonly LarkUserAccount[];
  disabled?: boolean;
  onChange: (form: T) => void;
}) {
  const { read, reply } = taskFormIdentities(form);
  const replyMode = form.replyMode ?? (reply.type === "bot" ? "thread" : "direct");
  const options = [
    ...bots.map((bot) => ({
      id: `bot:${bot.id}`,
      value: `bot:${bot.id}`,
      label: `机器人 · ${bot.name ?? bot.id}`,
      identity: { type: "bot", botId: bot.id } as LarkTaskIdentity,
    })),
    ...accounts.map((account) => ({
      id: `user:${account.id}`,
      value: `user:${account.id}`,
      label: `用户 · ${account.name || account.userId}`,
      description: account.state === "connected" ? "已连接" : "需要连接个人账号",
      identity: { type: "user", accountId: account.id } as LarkTaskIdentity,
    })),
  ];
  const setField = useCallback(
    <K extends keyof LarkTaskIdentityForm>(key: K, value: LarkTaskIdentityForm[K]) =>
      onChange({ ...form, [key]: value }),
    [form, onChange],
  );
  const mappings = useMemo(() => form.replyChatBindings ?? [], [form.replyChatBindings]);
  const rowPrefix = useId();
  const rowSequence = useRef(0);
  const rowIds = useRef<string[]>([]);
  while (rowIds.current.length < mappings.length)
    rowIds.current.push(`${rowPrefix}-${rowSequence.current++}`);
  const updateMapping = useCallback(
    (index: number, field: "sourceChatId" | "destinationChatId", value: string) => {
      setField(
        "replyChatBindings",
        mappings.map((entry, i) =>
          i === index
            ? { ...entry, [field]: value, readIdentity: read, replyIdentity: reply }
            : entry,
        ),
      );
    },
    [setField, mappings, read, reply],
  );
  const selectIdentity = useCallback(
    (kind: "read" | "reply", next: LarkTaskIdentity) => {
      rowIds.current = [];
      onChange(
        kind === "read"
          ? switchTaskReadIdentity(form, next)
          : { ...form, replyIdentity: next, replyChatBindings: [] },
      );
    },
    [form, onChange],
  );
  const updateListenChats = useCallback(
    (value: string) => setField("listenChats", value.split(/\s+/u).filter(Boolean)),
    [setField],
  );
  const updatePrefix = useCallback((value: string) => setField("triggerPrefix", value), [setField]);
  const updateReplyMode = useCallback(
    (value: "direct" | "quote" | "thread") => setField("replyMode", value),
    [setField],
  );
  const updateSendMode = useCallback(
    (value: "auto" | "review") => setField("sendMode", value),
    [setField],
  );
  const replyDisplay = useMemo(
    () => ({ label: { direct: "直接回复", quote: "引用回复", thread: "话题回复" }[replyMode] }),
    [replyMode],
  );
  const sendDisplay = useMemo(
    () => ({ label: form.sendMode === "review" ? "先审核后发送" : "自动发送" }),
    [form.sendMode],
  );
  const removeMapping = useCallback(
    (index: number) => {
      rowIds.current.splice(index, 1);
      setField(
        "replyChatBindings",
        mappings.filter((_, i) => i !== index),
      );
    },
    [mappings, setField],
  );
  const addMapping = useCallback(
    () =>
      setField("replyChatBindings", [
        ...mappings,
        { sourceChatId: "", destinationChatId: "", readIdentity: read, replyIdentity: reply },
      ]),
    [mappings, read, reply, setField],
  );
  return (
    <View style={styles.fields}>
      {(["read", "reply"] as const).map((kind) => {
        const identity = kind === "read" ? read : reply;
        return (
          <IdentitySelector
            key={kind}
            kind={kind}
            identity={identity}
            options={options}
            disabled={disabled}
            onSelect={selectIdentity}
          />
        );
      })}
      <Text style={settingsStyles.rowHint}>
        身份切换对新任务生效。名单和监听会话按读取账号保存；已有任务保留创建时的身份。个人账号的目录使用数字
        ID。
      </Text>
      {reply.type === "user" ? (
        <Text style={settingsStyles.rowHint}>
          用户身份按个人账号协议发送；不支持机器人 CardKit 评价按钮。可选先审核后发送。
        </Text>
      ) : null}
      <Field
        label="监听会话 ID（可选）"
        hint="每行一个读取身份下的会话 ID；留空按名单和该身份的可见会话处理。"
      >
        <FormTextInput
          accessibilityLabel="监听会话 ID（可选）"
          multiline
          editable={!disabled}
          value={(form.listenChats ?? []).join("\n")}
          onChangeText={updateListenChats}
        />
      </Field>
      <Field label="触发前缀（可选）" hint="留空不要求前缀，仍需满足名单、时间和其他触发条件。">
        <FormTextInput
          accessibilityLabel="触发前缀（可选）"
          editable={!disabled}
          value={form.triggerPrefix ?? ""}
          onChangeText={updatePrefix}
        />
      </Field>
      <SelectField
        label="回答方式"
        value={replyMode}
        options={replyOptions}
        selectedDisplay={replyDisplay}
        disabled={disabled}
        onChange={updateReplyMode}
        placeholder="选择回答方式"
        emptyText="暂无选项"
      />
      <SelectField
        label="发送方式"
        value={form.sendMode ?? "auto"}
        options={sendOptions}
        selectedDisplay={sendDisplay}
        disabled={disabled}
        onChange={updateSendMode}
        placeholder="选择发送方式"
        emptyText="暂无选项"
      />
      {larkTaskIdentityKey(read) !== larkTaskIdentityKey(reply) ? (
        <View style={styles.mappings}>
          <Text style={settingsStyles.rowTitle}>回答会话映射</Text>
          <Text style={settingsStyles.rowHint}>
            分别填写读取身份的原会话 ID 和回答身份可发送的会话
            ID；跨身份时必填。更换回答身份后须重新配置。
          </Text>
          {mappings.map((entry, index) => (
            <MappingRow
              key={rowIds.current[index]}
              entry={entry}
              index={index}
              disabled={disabled}
              onUpdate={updateMapping}
              onRemove={removeMapping}
            />
          ))}
          <Button variant="outline" disabled={disabled} onPress={addMapping}>
            添加映射
          </Button>
        </View>
      ) : null}
    </View>
  );
}
