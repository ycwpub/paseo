import { useCallback, useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import type { LarkUserAccount } from "@getpaseo/protocol/channel/lark/user-identity";
import {
  larkTaskIdentityKey,
  type LarkTaskIdentity,
} from "@getpaseo/protocol/channel/lark/task-identity";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { settingsStyles } from "@/styles/settings";
import {
  taskFormIdentities,
  switchTaskIdentity,
  switchTaskReplyIdentity,
  type LarkTaskIdentityForm,
} from "./lark-task-identity-form";

type IdentityForm = Parameters<typeof taskFormIdentities>[0];
const styles = StyleSheet.create({ fields: { gap: 12 } });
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
  identity,
  options,
  disabled,
  onSelect,
  label = "身份",
}: {
  identity: LarkTaskIdentity;
  options: IdentityOption[];
  disabled?: boolean;
  onSelect: (identity: LarkTaskIdentity) => void;
  label?: string;
}) {
  const key = larkTaskIdentityKey(identity);
  const selected = useMemo(
    () => options.find((option) => option.value === key) ?? { label: key },
    [options, key],
  );
  const handleChange = useCallback(
    (value: string) => {
      const next = options.find((option) => option.value === value)?.identity;
      if (next) onSelect(next);
    },
    [options, onSelect],
  );
  return (
    <SelectField
      label={label}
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

export function LarkTaskIdentitySelector({
  identity,
  bots,
  accounts,
  disabled,
  onSelect,
  label,
}: {
  identity: LarkTaskIdentity;
  bots: readonly LarkChannelBotStatus[];
  accounts: readonly LarkUserAccount[];
  disabled?: boolean;
  onSelect: (identity: LarkTaskIdentity) => void;
  label?: string;
}) {
  const options = [
    ...bots.map((bot) => ({
      id: "bot:" + bot.id,
      value: "bot:" + bot.id,
      label: "机器人 · " + (bot.bot?.name || bot.name || bot.id),
      identity: { type: "bot", botId: bot.id } as LarkTaskIdentity,
    })),
    ...accounts.map((account) => ({
      id: "user:" + account.id,
      value: "user:" + account.id,
      label: "用户 · " + (account.name || account.userId || account.id),
      description: account.state === "connected" ? "已连接" : "需要连接个人账号",
      identity: { type: "user", accountId: account.id } as LarkTaskIdentity,
    })),
  ];
  return (
    <IdentitySelector
      identity={identity}
      options={options}
      disabled={disabled}
      onSelect={onSelect}
      label={label}
    />
  );
}

export function LarkTaskIdentityFields<T extends IdentityForm>({
  form,
  bots,
  accounts,
  disabled,
  onChange,
  allowBotReply = false,
}: {
  form: T;
  bots: readonly LarkChannelBotStatus[];
  accounts: readonly LarkUserAccount[];
  disabled?: boolean;
  onChange: (form: T) => void;
  allowBotReply?: boolean;
}) {
  const { read, reply } = taskFormIdentities(form, allowBotReply);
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
  const selectIdentity = useCallback(
    (next: LarkTaskIdentity) => onChange(switchTaskIdentity(form, next, allowBotReply)),
    [form, onChange, allowBotReply],
  );
  const selectReplyIdentity = useCallback(
    (next: LarkTaskIdentity) => onChange(switchTaskReplyIdentity(form, next)),
    [form, onChange],
  );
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
  return (
    <View style={styles.fields}>
      <IdentitySelector
        identity={read}
        options={options}
        disabled={disabled}
        onSelect={selectIdentity}
      />
      {allowBotReply && read.type === "user" ? (
        <IdentitySelector
          label="回答身份"
          identity={reply}
          options={options.filter(
            (option) =>
              option.identity.type === "bot" || option.value === larkTaskIdentityKey(read),
          )}
          disabled={disabled}
          onSelect={selectReplyIdentity}
        />
      ) : null}
      <Text style={settingsStyles.rowHint}>
        {allowBotReply
          ? "替身可用用户身份监听、机器人回答；也可使用同一身份读取和回答。"
          : "所选身份同时用于读取和回答。"}
        身份切换对新任务生效，名单按账号保存；已有任务保留创建时的身份。
      </Text>
      {reply.type === "user" ? (
        <Text style={settingsStyles.rowHint}>
          用户身份按个人账号协议发送；不支持机器人 CardKit 评价按钮。可选先审核后发送。
        </Text>
      ) : null}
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
    </View>
  );
}
