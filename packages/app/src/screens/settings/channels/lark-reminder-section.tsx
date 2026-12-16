import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatSystemDateTime } from "@/utils/system-clock";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  LarkChannelBotStatus,
  LarkDirectory,
  LarkDirectoryChat,
  LarkDirectoryUser,
  LarkReminder,
  LarkReminderUpdateInput,
} from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";

import { Switch } from "@/components/ui/switch";
import { useHostFeature } from "@/runtime/host-features";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { formatLarkChatId, formatLarkUserOpenId } from "./lark-directory-format";
import { LarkReminderAudienceFields } from "./lark-reminder-audience-fields";
import { useLarkReminders } from "./use-lark-reminders";
import {
  larkReminderIdentity,
  assertLarkReminderAudience,
} from "@getpaseo/protocol/channel/lark/reminder-types";
import {
  larkTaskIdentityKey,
  type LarkTaskIdentity,
} from "@getpaseo/protocol/channel/lark/task-identity";
import { useLarkTaskDirectory } from "./use-lark-task-directory";
import { LarkTaskIdentitySelector } from "./lark-task-identity-fields";
import { larkTaskIdentityName } from "./lark-task-identity-name";

interface LarkReminderSharedProps {
  serverId: string;
  bots: LarkChannelBotStatus[];
  directory: LarkDirectory | null;
  directorySupported: boolean;
  resolveDirectoryUsers: (appId: string, emails: string[]) => Promise<LarkDirectoryUser[]>;
  resolveDirectoryChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
}

interface LarkReminderSectionProps extends LarkReminderSharedProps {
  onCreate: () => void;
  onEdit: (reminder: LarkReminder) => void;
}

interface LarkReminderEditorProps extends LarkReminderSharedProps {
  reminder?: LarkReminder | null;
  onSaved: () => void;
}

function splitOpenIds(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[\s,，;；]+/u)
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  );
}

function getAvailableReminderBots(
  bots: LarkChannelBotStatus[],
  reminder: LarkReminder | null | undefined,
): LarkChannelBotStatus[] {
  return bots.filter((bot) => bot.enabled || bot.id === reminder?.botId);
}

function createReminderEditorInitialState(
  reminder: LarkReminder | null | undefined,
  bots: LarkChannelBotStatus[],
) {
  return {
    name: reminder?.name ?? "",
    identity: reminder
      ? larkReminderIdentity(reminder)
      : ({ type: "bot", botId: bots[0]?.id ?? "" } as LarkTaskIdentity),
    bindings: reminder?.identityBindings ?? [],
    chatId: reminder?.chatId ?? "",
    targetOpenIds: reminder?.targetOpenIds ?? [],
    rawTargetOpenIds: reminder?.targetOpenIds.join(", ") ?? "",
    message: reminder?.message ?? "",
    frequencyMinutes: reminder ? String(reminder.frequencySeconds / 60) : "30",
  };
}

interface ReminderEditorValues {
  name: string;
  identity: LarkTaskIdentity;
  chatId: string;
  targetOpenIds: string[];
  rawTargetOpenIds: string;
  message: string;
  frequencyMinutes: string;
}

function buildReminderUpdateInput(
  values: ReminderEditorValues,
  directorySupported: boolean,
): { input: LarkReminderUpdateInput | null; error: string | null } {
  const parsedFrequency = Number(values.frequencyMinutes);
  const openIds = directorySupported ? values.targetOpenIds : splitOpenIds(values.rawTargetOpenIds);
  if (values.identity.type === "bot" && !values.identity.botId)
    return { input: null, error: "请选择飞书机器人或个人账号" };
  if (!values.chatId.trim()) return { input: null, error: "请选择提醒群聊" };
  if (openIds.length === 0) return { input: null, error: "至少从本地通讯录选择一个被提醒人" };
  if (!values.message.trim()) return { input: null, error: "请输入提醒文案" };
  if (!Number.isInteger(parsedFrequency) || parsedFrequency < 1) {
    return { input: null, error: "提醒频率必须是大于等于 1 的整数分钟" };
  }
  if (parsedFrequency > 43200)
    return { input: null, error: "提醒频率必须是 1 到 43200 的整数分钟" };
  return {
    input: {
      name: values.name.trim() || undefined,
      botId: values.identity.type === "bot" ? values.identity.botId : "",
      chatId: values.chatId.trim(),
      targetOpenIds: openIds,
      message: values.message.trim(),
      frequencySeconds: parsedFrequency * 60,
      sender: values.identity.type === "user" ? values.identity : { type: "bot" },
    },
    error: null,
  };
}

function statusLabel(reminder: LarkReminder): string {
  switch (reminder.status) {
    case "active":
      return "运行中";
    case "paused":
      return "已停止";
    case "completed":
      return "已收到回复";
    case "error":
      return "错误";
  }
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : formatSystemDateTime(date);
}

function ReminderRow({
  reminder,
  serverId,
  bots,
  directory,
  resolveDirectoryUsers,
  resolveDirectoryChats,
  busy,
  onEdit,
  onEnabledChange,
  onDelete,
}: {
  reminder: LarkReminder;
  serverId: string;
  bots: LarkChannelBotStatus[];
  directory: LarkDirectory | null;
  resolveDirectoryUsers: LarkReminderSharedProps["resolveDirectoryUsers"];
  resolveDirectoryChats: LarkReminderSharedProps["resolveDirectoryChats"];
  busy: boolean;
  onEdit: (reminder: LarkReminder) => void;
  onEnabledChange: (id: string, enabled: boolean) => void;
  onDelete: (id: string) => void;
}) {
  const identitySupported = useHostFeature(serverId, "larkReminderIdentities");
  const identity = useMemo(() => larkReminderIdentity(reminder), [reminder]);
  const taskDirectory = useLarkTaskDirectory({
    serverId,
    supported: identitySupported,
    identity,
    directory,
    resolveUsers: resolveDirectoryUsers,
    resolveChats: resolveDirectoryChats,
  });
  const bot = identity.type === "bot" ? bots.find((entry) => entry.id === identity.botId) : null;
  const botAppId = identity.type === "user" ? identity.accountId : (bot?.appId ?? null);
  const { resolveUsers, resolveChats } = taskDirectory;
  const targetsKey = reminder.targetOpenIds.join(",");
  useEffect(() => {
    if (identity.type !== "user" || !identitySupported) return;
    // 查询单个任务使用的群聊及联系人，目录失败时继续显示原始 ID。
    void resolveUsers(identity.accountId, targetsKey.split(",")).catch(() => {});
    void resolveChats(identity.accountId, reminder.chatId).catch(() => {});
  }, [identity, identitySupported, reminder.chatId, targetsKey, resolveUsers, resolveChats]);
  directory = taskDirectory.directory;
  const handleEdit = useCallback(() => onEdit(reminder), [onEdit, reminder]);
  const handleEnabledChange = useCallback(
    (enabled: boolean) => onEnabledChange(reminder.id, enabled),
    [onEnabledChange, reminder.id],
  );
  const handleDelete = useCallback(() => onDelete(reminder.id), [onDelete, reminder.id]);
  const detail = [
    `群 ${formatLarkChatId(directory?.chats ?? [], botAppId, reminder.chatId)}`,
    `被提醒人 ${reminder.targetOpenIds
      .map((openId) => formatLarkUserOpenId(directory?.users ?? [], botAppId, openId))
      .join("、")}`,
    `每 ${reminder.frequencySeconds / 60} 分钟`,
    `已发送 ${reminder.sendCount} 次`,
    larkTaskIdentityName(identity, taskDirectory.accounts, bots),
  ].join(" · ");
  return (
    <View style={styles.reminderRow}>
      <View style={styles.reminderContent}>
        <View style={styles.reminderTitleRow}>
          <Text style={settingsStyles.rowTitle}>{reminder.name}</Text>
          <Text style={styles.statusBadge}>{statusLabel(reminder)}</Text>
        </View>
        <Text style={settingsStyles.rowHint}>{detail}</Text>
        <Text style={styles.messageText}>{reminder.message}</Text>
        <Text style={styles.metaText}>下次提醒：{formatDate(reminder.nextRunAt)}</Text>
        {reminder.reply ? (
          <Text style={styles.successText}>
            {formatLarkUserOpenId(
              directory?.users ?? [],
              botAppId,
              reminder.reply.openId,
              reminder.reply.displayName,
            )}{" "}
            已于 {formatDate(reminder.reply.repliedAt)} 回复
          </Text>
        ) : null}
        {reminder.lastError ? (
          <Text style={settingsStyles.rowError}>{reminder.lastError}</Text>
        ) : null}
      </View>
      <View style={styles.rowActions}>
        <Button size="sm" variant="outline" onPress={handleEdit} disabled={busy}>
          编辑
        </Button>
        <Switch
          value={reminder.status === "active"}
          onValueChange={handleEnabledChange}
          disabled={busy}
          accessibilityLabel={`${reminder.name} reminder enabled`}
        />
        <Button size="sm" variant="destructive" onPress={handleDelete} disabled={busy}>
          删除
        </Button>
      </View>
    </View>
  );
}

function UpgradeRequiredCard() {
  return (
    <SettingsSection title="定时任务">
      <View style={settingsStyles.card}>
        <View style={settingsStyles.row}>
          <Text style={settingsStyles.rowHint}>更新 Paseo daemon 后可管理飞书定时提醒。</Text>
        </View>
      </View>
    </SettingsSection>
  );
}

export function LarkReminderSection({
  serverId,
  bots,
  directory,
  resolveDirectoryUsers,
  resolveDirectoryChats,
  onCreate,
  onEdit,
}: LarkReminderSectionProps) {
  const supported = useHostFeature(serverId, "larkReminders");
  const reminders = useLarkReminders(serverId, supported);
  const [actionError, setActionError] = useState<string | null>(null);

  const handleEnabledChange = useCallback(
    (id: string, enabled: boolean) => {
      setActionError(null);
      void reminders.setEnabled(id, enabled).catch((error) => {
        setActionError(error instanceof Error ? error.message : String(error));
      });
    },
    [reminders],
  );
  const handleDelete = useCallback(
    (id: string) => {
      setActionError(null);
      void reminders.deleteReminder(id).catch((error) => {
        setActionError(error instanceof Error ? error.message : String(error));
      });
    },
    [reminders],
  );

  if (!supported) return <UpgradeRequiredCard />;

  return (
    <SettingsSection title={`飞书定时提醒（${reminders.reminders.length}）`}>
      <View style={styles.listHeader}>
        <Text style={settingsStyles.rowHint}>
          任一被提醒人在群内回复后，任务会自动停止；也可以随时编辑、停止或删除。
        </Text>
        <Button variant="default" onPress={onCreate} testID="host-page-lark-create-reminder">
          创建定时任务
        </Button>
      </View>
      {actionError || reminders.error ? (
        <Text style={settingsStyles.rowError}>{actionError ?? reminders.error?.message}</Text>
      ) : null}
      <View style={settingsStyles.card}>
        {reminders.reminders.length > 0 ? (
          reminders.reminders.map((reminder, index) => (
            <View key={reminder.id} style={index === 0 ? undefined : settingsStyles.rowBorder}>
              <ReminderRow
                reminder={reminder}
                serverId={serverId}
                bots={bots}
                resolveDirectoryUsers={resolveDirectoryUsers}
                resolveDirectoryChats={resolveDirectoryChats}
                directory={directory}
                busy={reminders.isMutating}
                onEdit={onEdit}
                onEnabledChange={handleEnabledChange}
                onDelete={handleDelete}
              />
            </View>
          ))
        ) : (
          <View style={settingsStyles.row}>
            <Text style={settingsStyles.rowHint}>
              {reminders.isLoading ? "正在加载定时任务…" : "暂无定时任务。"}
            </Text>
          </View>
        )}
      </View>
    </SettingsSection>
  );
}

export function LarkReminderEditor({
  serverId,
  bots,
  directory,
  directorySupported,
  resolveDirectoryUsers,
  resolveDirectoryChats,
  reminder,
  onSaved,
}: LarkReminderEditorProps) {
  const supported = useHostFeature(serverId, "larkReminders");
  const reminders = useLarkReminders(serverId, supported);
  const isEditing = Boolean(reminder);
  const availableBots = useMemo(() => getAvailableReminderBots(bots, reminder), [bots, reminder]);
  const identitySupported = useHostFeature(serverId, "larkReminderIdentities");
  const [initialState] = useState(() => createReminderEditorInitialState(reminder, availableBots));
  const [name, setName] = useState(initialState.name);
  const [identity, setIdentity] = useState<LarkTaskIdentity>(initialState.identity);
  const [chatId, setChatId] = useState(initialState.chatId);
  const [targetOpenIds, setTargetOpenIds] = useState<string[]>(initialState.targetOpenIds);
  const [rawTargetOpenIds, setRawTargetOpenIds] = useState(initialState.rawTargetOpenIds);
  const [bindings, setBindings] = useState<NonNullable<LarkReminder["identityBindings"]>>(
    initialState.bindings,
  );
  const [message, setMessage] = useState(initialState.message);
  const [frequencyMinutes, setFrequencyMinutes] = useState(initialState.frequencyMinutes);
  const [formError, setFormError] = useState<string | null>(null);
  const taskDirectory = useLarkTaskDirectory({
    serverId,
    supported: identitySupported,
    identity,
    directory,
    resolveUsers: resolveDirectoryUsers,
    resolveChats: resolveDirectoryChats,
  });
  const accounts = taskDirectory.accounts;
  useEffect(() => {
    if (
      !reminder &&
      identity.type === "bot" &&
      !identity.botId &&
      availableBots.length === 0 &&
      accounts[0] &&
      identitySupported
    )
      setIdentity({ type: "user", accountId: accounts[0].id });
  }, [reminder, identity, availableBots, accounts, identitySupported]);
  const selectedBot = useMemo(
    () =>
      identity.type === "bot"
        ? (availableBots.find((bot) => bot.id === identity.botId) ?? null)
        : null,
    [availableBots, identity],
  );
  const audienceSupported = identity.type === "user" || directorySupported;
  const identityKey = larkTaskIdentityKey(identity);
  const audienceScope = useRef(identity);
  audienceScope.current = identity;
  const changeChat = useCallback(
    (value: string) => {
      if (audienceScope.current === identity) setChatId(value);
    },
    [identity],
  );
  const changeTargets = useCallback(
    (value: string[]) => {
      if (audienceScope.current === identity) setTargetOpenIds(value);
    },
    [identity],
  );
  const changeRawTargets = useCallback(
    (value: string) => {
      if (audienceScope.current === identity) setRawTargetOpenIds(value);
    },
    [identity],
  );
  const switchIdentity = useCallback(
    (next: LarkTaskIdentity) => {
      if (larkTaskIdentityKey(next) === larkTaskIdentityKey(identity)) return;
      audienceScope.current = next;
      const saved = {
        identity,
        chatId,
        targetOpenIds: audienceSupported ? targetOpenIds : splitOpenIds(rawTargetOpenIds),
      };
      const updated = bindings.filter(
        (item) => larkTaskIdentityKey(item.identity) !== larkTaskIdentityKey(identity),
      );
      if (identity.type !== "bot" || identity.botId) updated.push(saved);
      const restored = updated.find(
        (item) => larkTaskIdentityKey(item.identity) === larkTaskIdentityKey(next),
      );
      setBindings(updated);
      setIdentity(next);
      setChatId(restored?.chatId ?? "");
      setTargetOpenIds(restored?.targetOpenIds ?? []);
      setRawTargetOpenIds(restored?.targetOpenIds.join(", ") ?? "");
      setFormError(null);
    },
    [identity, chatId, targetOpenIds, rawTargetOpenIds, audienceSupported, bindings],
  );
  const handleSave = useCallback(async () => {
    const result = buildReminderUpdateInput(
      {
        name,
        identity,
        chatId,
        targetOpenIds,
        rawTargetOpenIds,
        message,
        frequencyMinutes,
      },
      audienceSupported,
    );
    if (!result.input) {
      setFormError(result.error);
      return;
    }
    if (identity.type === "user" && !identitySupported) {
      setFormError("当前主机不支持用户身份定时提醒，请升级 Paseo daemon");
      return;
    }
    result.input.identityBindings = [
      ...bindings.filter(
        (item) => larkTaskIdentityKey(item.identity) !== larkTaskIdentityKey(identity),
      ),
      { identity, chatId: result.input.chatId, targetOpenIds: result.input.targetOpenIds },
    ];
    try {
      assertLarkReminderAudience(result.input);
      setFormError(null);
      if (reminder) {
        await reminders.update(reminder.id, result.input);
      } else {
        await reminders.create({ ...result.input, enabled: true });
      }
      onSaved();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    }
  }, [
    identity,
    identitySupported,
    bindings,
    chatId,
    audienceSupported,
    frequencyMinutes,
    message,
    name,
    onSaved,
    rawTargetOpenIds,
    reminder,
    reminders,
    targetOpenIds,
  ]);
  const reminderNameAssist = useMemo<
    import("@/plugins/text-assist").HostTextAssistOptions | undefined
  >(
    () => ({
      serverId,
      mode: "title_generate",
      label: "提醒名称",
      context: () => ({ purpose: "Lark scheduled reminder", extra: message }),
    }),
    [serverId, message],
  );
  const reminderMessageAssist = useMemo<
    import("@/plugins/text-assist").HostTextAssistOptions | undefined
  >(
    () => ({
      serverId,
      mode: "message_polish",
      label: "提醒消息",
      context: () => ({
        purpose: "Lark scheduled reminder",
        sessionTitle: name,
        scheduleSummary: `${frequencyMinutes} minutes`,
      }),
    }),
    [serverId, name, frequencyMinutes],
  );

  if (!supported) return <UpgradeRequiredCard />;
  return (
    <SettingsSection title={isEditing ? "编辑定时任务" : "创建定时任务"}>
      <View style={styles.formCard}>
        <Text style={settingsStyles.rowHint}>
          任一被提醒人在任务启动后向该群发送消息，即视为已回复并自动停止。提醒间隔最短 1 分钟。
        </Text>
        <Field label="任务名称">
          <FormTextInput
            value={name}
            onChangeText={setName}
            placeholder="例如：等待方案确认"
            textAssist={reminderNameAssist}
          />
        </Field>
        <LarkTaskIdentitySelector
          label="发送身份"
          identity={identity}
          bots={availableBots}
          accounts={identitySupported ? accounts : []}
          disabled={reminders.isMutating}
          onSelect={switchIdentity}
        />
        <Text style={settingsStyles.rowHint}>
          所选身份同时用于发送提醒和读取回复；群聊与被提醒人按身份保存。
        </Text>
        {!identitySupported ? (
          <Text style={settingsStyles.rowHint}>
            当前主机仅支持机器人提醒；升级后可选择用户身份。
          </Text>
        ) : null}
        {reminder?.lastError || taskDirectory.error ? (
          <Text style={settingsStyles.rowError}>{reminder?.lastError ?? taskDirectory.error}</Text>
        ) : null}
        <LarkReminderAudienceFields
          key={identityKey}
          serverId={serverId}
          directorySupported={audienceSupported}
          selectedBot={selectedBot}
          accountId={identity.type === "user" ? identity.accountId : null}
          directory={taskDirectory.directory}
          chatId={chatId}
          targetOpenIds={targetOpenIds}
          rawTargetOpenIds={rawTargetOpenIds}
          onChatIdChange={changeChat}
          onTargetOpenIdsChange={changeTargets}
          onRawTargetOpenIdsChange={changeRawTargets}
          resolveDirectoryUsers={taskDirectory.resolveUsers}
          resolveDirectoryChats={taskDirectory.resolveChats}
        />
        <Field label="@ 提醒文案">
          <FormTextInput
            value={message}
            textAssist={reminderMessageAssist}
            onChangeText={setMessage}
            placeholder="请确认并回复本消息"
            multiline
            textInputStyle={styles.textarea}
          />
        </Field>
        <Field label="提醒频率（分钟）">
          <FormTextInput
            value={frequencyMinutes}
            onChangeText={setFrequencyMinutes}
            keyboardType="numeric"
            placeholder="30"
          />
        </Field>
        {formError || reminders.error ? (
          <Text style={settingsStyles.rowError}>{formError ?? reminders.error?.message}</Text>
        ) : null}
        <View style={styles.submitRow}>
          <Button
            variant="default"
            onPress={handleSave}
            loading={reminders.isMutating}
            disabled={reminders.isMutating || (identity.type === "bot" && !identity.botId)}
          >
            {isEditing ? "保存" : "创建并开启"}
          </Button>
        </View>
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  listHeader: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    justifyContent: "space-between",
    marginBottom: theme.spacing[3],
  },
  formCard: {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    gap: theme.spacing[4],
    padding: theme.spacing[4],
  },
  textarea: {
    minHeight: 88,
    textAlignVertical: "top",
  },
  submitRow: {
    alignItems: "flex-end",
  },
  reminderRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[4],
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[4],
  },
  reminderContent: {
    flex: 1,
    minWidth: 240,
  },
  reminderTitleRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  statusBadge: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.full,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  messageText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[2],
  },
  metaText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
  successText: {
    color: theme.colors.statusSuccess,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
  rowActions: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
}));
