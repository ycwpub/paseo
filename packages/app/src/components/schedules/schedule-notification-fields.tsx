import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Field, FormTextInput } from "@/components/ui/form-field";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { SelectField } from "@/components/ui/select-field";
import { Button } from "@/components/ui/button";
import type { ControlSize } from "@/components/ui/control-geometry";
import { useSessionStore } from "@/stores/session-store";
import {
  buildScheduleNotification,
  resetScheduleNotificationIdentity,
  type ScheduleNotificationDraft,
} from "@/schedules/schedule-notification-model";
import type { DaemonClient } from "@getpaseo/client";
import type { ScheduleNotificationEvaluation } from "@getpaseo/protocol/schedule/result-notifications";
import type { LarkUserIdentityAction } from "@getpaseo/protocol/channel/lark/user-identity";
import type { LarkAnswerCardAction } from "@getpaseo/protocol/channel/lark/answer-card-actions";
import { LarkTaskAnswerEvaluationField } from "@/screens/settings/channels/lark-task-answer-evaluation-field";
import { LarkTaskAnswerCardActionsField } from "@/screens/settings/channels/lark-task-answer-card-actions-field";
import { useLarkChatDirectory } from "@/screens/settings/channels/use-lark-chat-directory";
import { larkChatDirectoryProgressLabel } from "@/screens/settings/channels/lark-user-chat-directory";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";

const directoryLoaded = () => {};

interface Option {
  id: string;
  label: string;
  channel?: ScheduleNotificationDraft["channel"];
  appId?: string;
  answerEvaluationEnabled?: boolean;
  answerCardActions?: LarkAnswerCardAction[];
}
interface FieldsProps {
  serverId: string;
  draft: ScheduleNotificationDraft;
  onChange: (value: ScheduleNotificationDraft) => void;
  error: string | null;
  taskName: string;
  size: ControlSize;
}
const CHANNELS: { id: ScheduleNotificationDraft["channel"]; label: string }[] = [
  { id: "none", label: "不通知" },
  { id: "lark-user", label: "飞书 · 用户身份" },
  { id: "lark-bot", label: "飞书 · 机器人身份" },
  { id: "wecom", label: "微信 · 企业微信机器人" },
];
const CONDITIONS: { id: ScheduleNotificationDraft["condition"]; label: string }[] = [
  { id: "always", label: "每次通知" },
  { id: "matches", label: "正则匹配时通知" },
  { id: "does-not-match", label: "正则不匹配时通知" },
];
const CONTENTS: { id: ScheduleNotificationDraft["content"]; label: string }[] = [
  { id: "result", label: "完整最终结果" },
  { id: "match", label: "正则匹配内容" },
  { id: "template", label: "自定义模板" },
];
function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  size,
}: {
  label: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (value: T) => void;
  size: ControlSize;
}) {
  const display = useMemo(
    () => ({ label: options.find((option) => option.id === value)?.label ?? value }),
    [options, value],
  );
  const choices = useMemo(
    () => options.map((option) => ({ id: option.id, label: option.label, value: option.id })),
    [options],
  );
  return (
    <SelectField
      label={label}
      value={value}
      selectedDisplay={display}
      options={choices}
      onChange={onChange}
      placeholder="请选择"
      emptyText="没有可用选项"
      size={size}
    />
  );
}
function recipientHint(channel: ScheduleNotificationDraft["channel"]): string {
  if (channel === "lark-user") return "个人目录中的数字会话 ID";
  if (channel === "lark-bot") return "机器人可访问的 chat_id（oc_ 开头）";
  return "单聊填写 userid，群聊填写 chatid";
}
function NotificationRules({
  draft,
  onChange,
  error,
  taskName,
  serverId,
  size,
  client,
}: FieldsProps & { client: DaemonClient | null | undefined }) {
  const [sample, setSample] = useState("");
  const [preview, setPreview] = useState<ScheduleNotificationEvaluation | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const generation = useRef(0);
  const change = useCallback(
    (patch: Partial<ScheduleNotificationDraft>) => onChange({ ...draft, ...patch }),
    [draft, onChange],
  );
  const conditionChanged = useCallback(
    (condition: ScheduleNotificationDraft["condition"]) => change({ condition }),
    [change],
  );
  const contentChanged = useCallback(
    (content: ScheduleNotificationDraft["content"]) => change({ content }),
    [change],
  );
  const patternChanged = useCallback((pattern: string) => change({ pattern }), [change]);
  const flagsChanged = useCallback((flags: string) => change({ flags }), [change]);
  const templateChanged = useCallback((template: string) => change({ template }), [change]);
  useEffect(() => {
    generation.current += 1;
    setPreview(null);
    setPreviewError(null);
    setPreviewing(false);
    return () => {
      generation.current += 1;
    };
  }, [draft, sample, taskName, serverId]);
  const testMatch = useCallback(async () => {
    const current = ++generation.current;
    setPreviewing(true);
    setPreviewError(null);
    setPreview(null);
    try {
      const config = buildScheduleNotification(draft);
      if (!client || !config) return;
      const evaluation = await client.previewScheduleNotification({
        config,
        context: { taskName, result: sample, status: "succeeded", error: "" },
      });
      if (current === generation.current) setPreview(evaluation);
    } catch (failure) {
      if (current === generation.current)
        setPreviewError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (current === generation.current) setPreviewing(false);
    }
  }, [client, draft, sample, taskName]);
  const runPreview = useCallback(() => {
    void testMatch();
  }, [testMatch]);
  return (
    <>
      <Choice
        label="通知条件"
        value={draft.condition}
        options={CONDITIONS}
        onChange={conditionChanged}
        size={size}
      />
      <Field label="正则表达式" hint="使用首个匹配；完整匹配可使用 ^ 和 $">
        <FormTextInput
          size={size}
          initialValue={draft.pattern}
          onChangeText={patternChanged}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="异常：(?<detail>.+)"
          testID="schedule-notification-pattern"
        />
      </Field>
      <Field label="正则标志" hint="支持 i（忽略大小写）、m（多行）、s（跨行）、u（Unicode）">
        <FormTextInput
          size={size}
          initialValue={draft.flags}
          onChangeText={flagsChanged}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="例如：im"
        />
      </Field>
      <Choice
        label="通知内容"
        value={draft.content}
        options={CONTENTS}
        onChange={contentChanged}
        size={size}
      />
      {draft.content === "template" ? (
        <Field
          label="通知模板"
          hint={"支持 ${taskName}、${result}、${status}、${error}、${match}、${1}、${groups.name}"}
        >
          <FormTextInput
            size={size}
            initialValue={draft.template}
            onChangeText={templateChanged}
            multiline
            numberOfLines={3}
            placeholder={"任务 ${taskName}：${groups.detail}"}
            testID="schedule-notification-template"
          />
        </Field>
      ) : null}
      {error ? (
        <Text style={styles.error} testID="schedule-notification-error">
          {error}
        </Text>
      ) : null}
      <Field label="最终结果样例" hint="仅试匹配，不发送消息">
        <FormTextInput
          size={size}
          initialValue={sample}
          onChangeText={setSample}
          multiline
          numberOfLines={3}
          placeholder="粘贴一份任务最终结果"
          testID="schedule-notification-sample"
        />
      </Field>
      <Button
        variant="secondary"
        disabled={previewing || Boolean(error)}
        onPress={runPreview}
        testID="schedule-notification-preview"
      >
        {previewing ? "匹配中…" : "试匹配"}
      </Button>
      {previewError ? <Text style={styles.error}>{previewError}</Text> : null}
      {preview ? (
        <View style={styles.preview} testID="schedule-notification-preview-result">
          <Text style={styles.text}>
            {preview.shouldNotify ? "将发送通知" : "跳过通知：" + preview.reason}
          </Text>
          <Text selectable style={styles.text}>
            {preview.text}
          </Text>
          <Text selectable style={styles.hint}>
            匹配：{preview.match || "无"}
            {"\n"}捕获组：{JSON.stringify({ captures: preview.captures, groups: preview.groups })}
          </Text>
        </View>
      ) : null}
    </>
  );
}
function ScheduleBotCardFields({
  identities,
  draft,
  onChange,
  supported,
}: {
  identities: Option[];
  draft: ScheduleNotificationDraft;
  onChange: (value: ScheduleNotificationDraft) => void;
  supported: boolean;
}) {
  const selectedBot = useMemo(
    () =>
      identities.find(
        (identity) => identity.channel === "lark-bot" && identity.id === draft.identityId,
      ),
    [identities, draft.identityId],
  );
  const effectiveEvaluationEnabled =
    draft.answerEvaluationEnabled ?? selectedBot?.answerEvaluationEnabled === true;
  const toggleEvaluation = useCallback(() => {
    onChange({ ...draft, answerEvaluationEnabled: !effectiveEvaluationEnabled });
  }, [draft, effectiveEvaluationEnabled, onChange]);
  const changeAnswerCardActions = useCallback(
    (answerCardActions: LarkAnswerCardAction[] | null) => onChange({ ...draft, answerCardActions }),
    [draft, onChange],
  );
  return (
    <>
      <LarkTaskAnswerEvaluationField
        checked={effectiveEvaluationEnabled}
        onToggle={toggleEvaluation}
        supported={supported}
        isSaving={false}
        hint={
          draft.answerEvaluationEnabled === null
            ? "未单独设置时沿用发送机器人的评价设置；关闭后本次通知使用普通消息。"
            : "仅对此定时任务的结果通知生效；开启后结果与评价按钮合在同一卡片。"
        }
      />
      <LarkTaskAnswerCardActionsField
        value={draft.answerCardActions}
        sendingBot={selectedBot}
        onChange={changeAnswerCardActions}
        supported={supported}
        evaluationEnabled={effectiveEvaluationEnabled}
        allowVoice={false}
      />
    </>
  );
}
export function ScheduleNotificationFields(props: FieldsProps) {
  const { serverId, draft, onChange, size } = props;
  const client = useSessionStore((state) => state.sessions[serverId]?.client);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.scheduleResultNotifications === true,
  );
  const [identities, setIdentities] = useState<Option[]>([]);
  const [botChats, setBotChats] = useState<(Option & { appId: string })[]>([]);
  const [loadErrors, setLoadErrors] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const requestDirectory = useCallback(
    async (action: LarkUserIdentityAction) => {
      if (!client || !connected) throw new Error("主机未连接");
      return client.manageLarkUserIdentity(action);
    },
    [client, connected],
  );
  const directory = useLarkChatDirectory({
    accountId: draft.channel === "lark-user" ? draft.identityId : "",
    connected,
    start: "",
    end: "",
    request: requestDirectory,
    onLoaded: directoryLoaded,
  });
  const recipientInput = useRef<EditingTextInputHandle>(null);
  const change = useCallback(
    (patch: Partial<ScheduleNotificationDraft>) => onChange({ ...draft, ...patch }),
    [draft, onChange],
  );
  const channelChanged = useCallback(
    (channel: ScheduleNotificationDraft["channel"]) =>
      onChange({ ...resetScheduleNotificationIdentity(draft), channel }),
    [draft, onChange],
  );
  const identityChanged = useCallback(
    (identityId: string) => change({ identityId, chatId: "", label: "" }),
    [change],
  );
  const recipientChanged = useCallback((chatId: string) => change({ chatId, label: "" }), [change]);
  const chatSelected = useCallback(
    (chatId: string, display: { label: string }) => {
      recipientInput.current?.replaceText(chatId);
      change({ chatId, label: display.label });
    },
    [change],
  );
  const identityOptions = useMemo(
    () =>
      identities
        .filter((identity) => identity.channel === draft.channel)
        .map((identity) => ({ id: identity.id, value: identity.id, label: identity.label })),
    [identities, draft.channel],
  );
  const identityDisplay = useMemo(
    () =>
      draft.identityId
        ? {
            label:
              identities.find(
                (identity) =>
                  identity.channel === draft.channel && identity.id === draft.identityId,
              )?.label ?? draft.identityId,
          }
        : null,
    [identities, draft.channel, draft.identityId],
  );
  const chatOptions = useMemo(() => {
    let chats: Option[] = [];
    if (draft.channel === "lark-user") {
      const term = query.trim().toLocaleLowerCase();
      chats = directory.loadedChats
        .filter(
          (chat) =>
            !term || chat.id.includes(term) || chat.name?.toLocaleLowerCase().includes(term),
        )
        .map((chat) => ({ id: chat.id, label: chat.name || chat.id }));
    }
    if (draft.channel === "lark-bot") {
      const identity = identities.find(
        (option) => option.channel === draft.channel && option.id === draft.identityId,
      );
      chats = botChats.filter((chat) => chat.appId === identity?.appId);
    }
    return chats.map((chat) => ({ id: chat.id, value: chat.id, label: chat.label }));
  }, [directory.loadedChats, query, botChats, identities, draft.channel, draft.identityId]);
  const chatDisplay = useMemo(
    () => (draft.chatId ? { label: draft.label || draft.chatId } : null),
    [draft.chatId, draft.label],
  );
  useEffect(() => {
    setQuery("");
  }, [client, serverId, draft.identityId, draft.channel]);
  useEffect(() => {
    let alive = true;
    setIdentities([]);
    setBotChats([]);
    setLoadErrors({});
    if (!client || !supported) return;
    void Promise.allSettled([
      client.manageLarkUserIdentity({ op: "list" }),
      client.getLarkChannelStatus(),
      client.manageWecomChannel({ action: "list" }),
    ]).then(([users, bots, wecom]) => {
      if (!alive) return undefined;
      const options: Option[] = [];
      const errors: Record<string, string> = {};
      if (users.status === "fulfilled" && !users.value.error)
        options.push(
          ...users.value.accounts.map((account) => ({
            id: account.id,
            label:
              (account.name || account.id) +
              " · " +
              (account.state === "connected" ? "已连接" : "未连接"),
            channel: "lark-user" as const,
          })),
        );
      else
        errors["lark-user"] =
          users.status === "rejected"
            ? String(users.reason)
            : (users.value.error ?? "加载账号失败");
      if (bots.status === "fulfilled" && !bots.value.error) {
        options.push(
          ...(bots.value.status?.bots ?? []).map((bot) => ({
            id: bot.id,
            appId: bot.appId ?? "",
            label: (bot.name || bot.id) + (bot.enabled ? "" : " · 已停用"),
            channel: "lark-bot" as const,
            answerEvaluationEnabled: bot.answerEvaluationEnabled,
            answerCardActions: bot.answerCardActions,
          })),
        );
        setBotChats(
          (bots.value.status?.directory?.chats ?? []).map((chat) => ({
            id: chat.chatId,
            label: chat.name || chat.chatId,
            appId: chat.appId,
          })),
        );
      } else
        errors["lark-bot"] =
          bots.status === "rejected" ? String(bots.reason) : (bots.value.error ?? "加载机器人失败");
      if (wecom.status === "fulfilled" && !wecom.value.error)
        options.push(
          ...wecom.value.bots.map((bot) => ({
            id: bot.botKey,
            label: (bot.config.name || bot.config.botId) + (bot.config.enabled ? "" : " · 已停用"),
            channel: "wecom" as const,
          })),
        );
      else
        errors.wecom =
          wecom.status === "rejected"
            ? String(wecom.reason)
            : (wecom.value.error ?? "加载企业微信机器人失败");
      setIdentities(options);
      setLoadErrors(errors);
      return undefined;
    });
    return () => {
      alive = false;
    };
  }, [client, serverId, supported]);
  const runFindChats = useCallback(() => {
    if (!directory.result) void directory.load();
  }, [directory]);
  if (!supported)
    return (
      <Field label="结果通知" hint="请更新主机以使用飞书或企业微信结果通知">
        <Text style={styles.hint}>当前主机不支持结果通知</Text>
      </Field>
    );
  return (
    <View style={styles.fields} testID="schedule-notification-fields">
      <Choice
        label="结果通知"
        value={draft.channel}
        options={CHANNELS}
        onChange={channelChanged}
        size={size}
      />
      {draft.channel !== "none" ? (
        <>
          <SelectField
            label="发送身份"
            value={draft.identityId || null}
            selectedDisplay={identityDisplay}
            options={identityOptions}
            onChange={identityChanged}
            placeholder="选择当前主机的账号或机器人"
            emptyText="请先在渠道设置中添加账号或机器人"
            size={size}
            testID="schedule-notification-identity"
          />
          {loadErrors[draft.channel] ? (
            <Text style={styles.error}>{loadErrors[draft.channel]}</Text>
          ) : null}
          {draft.channel === "lark-user" ? (
            <Field
              label="查找接收会话"
              hint="读取所选账号的私聊和群聊，按名称或 ID 筛选；再次查找复用完整目录。"
            >
              <FormTextInput
                size={size}
                initialValue={query}
                resetKey={draft.identityId}
                onChangeText={setQuery}
                placeholder="会话名称关键词"
              />
              <Button
                variant="secondary"
                disabled={!draft.identityId || !connected || directory.loading}
                onPress={runFindChats}
              >
                查找会话
              </Button>
              {directory.loading ? (
                <>
                  <Text style={styles.hint}>
                    {larkChatDirectoryProgressLabel(directory.progress)}
                  </Text>
                  <Button variant="secondary" onPress={directory.cancel}>
                    取消读取
                  </Button>
                </>
              ) : null}
              {directory.notice ? <Text style={styles.hint}>{directory.notice}</Text> : null}
              {directory.result && !chatOptions.length ? (
                <Text style={styles.hint}>没有匹配的会话，可修改关键词。</Text>
              ) : null}
              {directory.hasUnresolvedNames ? (
                <Text style={styles.hint}>部分私聊未读取到姓名，可使用会话 ID。</Text>
              ) : null}
            </Field>
          ) : null}
          {draft.channel === "lark-user" && directory.error ? (
            <Text style={styles.error}>{directory.error}</Text>
          ) : null}
          {chatOptions.length ? (
            <SelectField
              label="接收会话"
              value={draft.chatId || null}
              selectedDisplay={chatDisplay}
              options={chatOptions}
              onChange={chatSelected}
              placeholder="选择接收会话"
              emptyText="没有可用会话"
              size={size}
            />
          ) : null}
          <Field label="接收对象 ID" hint={recipientHint(draft.channel)}>
            <FormTextInput
              ref={recipientInput}
              size={size}
              key={serverId + ":" + draft.channel + ":" + draft.identityId}
              initialValue={draft.chatId}
              onChangeText={recipientChanged}
              autoCapitalize="none"
              autoCorrect={false}
              testID="schedule-notification-recipient"
            />
          </Field>
          {draft.channel === "lark-bot" ? (
            <ScheduleBotCardFields
              identities={identities}
              draft={draft}
              onChange={onChange}
              supported={supported}
            />
          ) : null}
          <NotificationRules {...props} client={client} />
        </>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  fields: { gap: 16 },
  preview: {
    gap: 8,
    padding: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 8,
  },
  text: { color: theme.colors.foreground, fontSize: 13 },
  hint: { color: theme.colors.foregroundMuted, fontSize: 12 },
  error: { color: theme.colors.destructive, fontSize: 12 },
}));
