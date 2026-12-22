/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Dynamic target rows and pickers bind edits to the current notification draft. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Field, FormTextInput } from "@/components/ui/form-field";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { SelectField } from "@/components/ui/select-field";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import type { ControlSize } from "@/components/ui/control-geometry";
import { useSessionStore } from "@/stores/session-store";
import {
  buildScheduleNotification,
  createScheduleNotificationTarget,
  resetScheduleNotificationIdentity,
  type ScheduleNotificationChatType,
  type ScheduleNotificationDraft,
  type ScheduleNotificationTargetDraft,
} from "@/schedules/schedule-notification-model";
import type { DaemonClient } from "@getpaseo/client";
import type {
  ScheduleNotificationEvaluation,
  ScheduleNotificationMention,
} from "@getpaseo/protocol/schedule/result-notifications";
import type {
  LarkUserIdentityAction,
  LarkUserIdentityResponse,
} from "@getpaseo/protocol/channel/lark/user-identity";
import type { LarkAnswerCardAction } from "@getpaseo/protocol/channel/lark/answer-card-actions";
import { LarkTaskAnswerEvaluationField } from "@/screens/settings/channels/lark-task-answer-evaluation-field";
import { LarkTaskAnswerCardActionsField } from "@/screens/settings/channels/lark-task-answer-card-actions-field";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";

interface Option {
  id: string;
  label: string;
  channel?: ScheduleNotificationDraft["channel"];
  appId?: string;
  userId?: string;
  name?: string;
  email?: string;
  answerEvaluationEnabled?: boolean;
  answerCardActions?: LarkAnswerCardAction[];
}
interface RecipientUser {
  id: string;
  name: string;
  email?: string;
}
interface RecipientGroup {
  id: string;
  name: string;
}
interface BotDirectoryUser extends RecipientUser {
  appId: string;
}
type RecipientPick = ({ kind: "group" } & RecipientGroup) | ({ kind: "user" } & RecipientUser);
interface FieldsProps {
  serverId: string;
  draft: ScheduleNotificationDraft;
  onChange: (value: ScheduleNotificationDraft) => void;
  error: string | null;
  taskName: string;
  size: ControlSize;
}
interface TargetListProps {
  serverId: string;
  client: DaemonClient | null | undefined;
  connected: boolean;
  draft: ScheduleNotificationDraft;
  targets: ScheduleNotificationTargetDraft[];
  identities: Option[];
  botChats: (Option & { appId: string })[];
  botUsers: BotDirectoryUser[];
  size: ControlSize;
  onTargetsChange: (targets: ScheduleNotificationTargetDraft[]) => void;
}
const MAX_TARGETS = 20;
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
const CHAT_TYPES: { id: ScheduleNotificationChatType; label: string }[] = [
  { id: "private", label: "私聊" },
  { id: "group", label: "群聊" },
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
function recipientHint(
  channel: ScheduleNotificationDraft["channel"],
  chatType: ScheduleNotificationChatType,
) {
  if (channel === "lark-bot") {
    return chatType === "private"
      ? "单聊填写用户 open_id（ou_ 开头）"
      : "群聊填写 chat_id（oc_ 开头）";
  }
  return chatType === "private" ? "单聊填写 userid" : "群聊填写 chatid";
}
function formatRecipientUserLabel(user: RecipientUser, self = false): string {
  const name = user.name.trim() || user.id;
  const email = user.email?.trim();
  if (email) return `${name}（${email}${self ? "，自己" : ""}）`;
  return self ? `${name}（自己）` : name;
}
function formatRecipientGroupLabel(group: RecipientGroup): string {
  const name = group.name.trim() || group.id;
  return name === group.id ? name : `${name}（${group.id}）`;
}
function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function dedupeById<T extends { id: string }>(items: T[]): T[] {
  return [...new Map(items.map((item) => [item.id, item])).values()];
}
function recipientFieldHint(target: ScheduleNotificationTargetDraft): string {
  if (target.chatId) return "已选择；切换发送身份后需重新选择。";
  if (target.chatType === "group") return "请搜索并选择群聊，可在下方选择要 @ 的群成员。";
  return "请搜索姓名、邮箱或用户 ID，或点击「发给自己」。";
}
function summarizeTarget(target: ScheduleNotificationTargetDraft): string {
  const kind = target.chatType === "group" ? "群聊" : "私聊";
  const place = target.label.trim() || target.chatId.trim() || "未选择";
  if (target.chatType === "group" && target.mentions.length > 0) {
    return `${kind} · ${place} · @ ${target.mentions.map((mention) => mention.name).join("、")}`;
  }
  return `${kind} · ${place}`;
}
async function searchPersonalRecipients({
  request,
  identityId,
  query,
  groupSearchSupported,
  contactSearchSupported,
}: {
  request: (action: LarkUserIdentityAction) => Promise<LarkUserIdentityResponse>;
  identityId: string;
  query: string;
  groupSearchSupported: boolean;
  contactSearchSupported: boolean;
}): Promise<{
  groups: RecipientGroup[];
  users: RecipientUser[];
  failures: string[];
  notices: string[];
}> {
  const searchGroups = async (): Promise<{ groups: RecipientGroup[]; truncated: boolean }> => {
    if (!groupSearchSupported) return { groups: [], truncated: false };
    const response = await request({ op: "chats", accountId: identityId, query });
    if (response.error) throw new Error(response.error);
    return {
      groups: (response.chats ?? [])
        .filter((chat) => chat.type === "group")
        .map((chat) => ({ id: chat.id, name: chat.name || chat.id })),
      truncated: response.chatQuery?.complete === false,
    };
  };
  const searchUsers = async (): Promise<RecipientUser[]> => {
    if (!contactSearchSupported) return [];
    const response = await request(
      /^\d+$/.test(query)
        ? { op: "users", accountId: identityId, userIds: [query] }
        : { op: "user_search", accountId: identityId, queries: [query] },
    );
    if (response.error) throw new Error(response.error);
    return (response.users ?? []).map((user) => ({
      id: user.id,
      name: user.name || user.id,
      email: user.email || undefined,
    }));
  };
  const [groupResult, userResult] = await Promise.allSettled([searchGroups(), searchUsers()]);
  const failures: string[] = [];
  const notices: string[] = [];
  if (groupResult.status === "rejected")
    failures.push(`群聊搜索失败：${failureText(groupResult.reason)}`);
  else if (groupResult.value.truncated)
    notices.push("匹配的群聊较多，仅显示部分结果，请输入更完整的群名称缩小搜索范围。");
  if (userResult.status === "rejected")
    failures.push(`联系人搜索失败：${failureText(userResult.reason)}`);
  return {
    groups: groupResult.status === "fulfilled" ? dedupeById(groupResult.value.groups) : [],
    users: userResult.status === "fulfilled" ? dedupeById(userResult.value) : [],
    failures,
    notices,
  };
}
function MentionChecklist({
  users,
  selectedIds,
  onToggle,
  testID,
  emptyText,
}: {
  users: RecipientUser[];
  selectedIds: ReadonlySet<string>;
  onToggle: (user: RecipientUser) => void;
  testID: string;
  emptyText: string;
}) {
  const [filter, setFilter] = useState("");
  const matches = useMemo(() => {
    const normalized = filter.trim().toLocaleLowerCase();
    const filtered = normalized
      ? users.filter((user) =>
          [user.name, user.email, user.id].some((value) =>
            value?.toLocaleLowerCase().includes(normalized),
          ),
        )
      : users;
    return filtered.slice(0, 40);
  }, [filter, users]);
  return (
    <Field
      label="群内 @ 用户（可选）"
      hint="选择要在同一条消息里 @ 的用户；不选择则发送普通消息。"
      testID={testID}
    >
      {users.length > 0 ? (
        <>
          <FormTextInput
            size="sm"
            initialValue={filter}
            onChangeText={setFilter}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="筛选群成员姓名或邮箱"
            testID={`${testID}-filter`}
          />
          {matches.length === 0 ? (
            <Text style={styles.hint}>没有匹配的群成员。</Text>
          ) : (
            <View style={styles.optionList}>
              {matches.map((user) => (
                <CheckboxRow
                  key={user.id}
                  checked={selectedIds.has(user.id)}
                  onToggle={() => onToggle(user)}
                  accessibilityLabel={`选择 @ ${user.name}`}
                  testID={`${testID}-${user.id}`}
                  style={styles.optionRow}
                >
                  <View style={styles.optionText}>
                    <Text style={styles.text}>{user.name}</Text>
                    {user.email ? <Text style={styles.hint}>{user.email}</Text> : null}
                  </View>
                </CheckboxRow>
              ))}
            </View>
          )}
          {users.length > 40 ? (
            <Text style={styles.hint}>共 {users.length} 位可 @ 用户，请输入关键词缩小范围。</Text>
          ) : null}
        </>
      ) : (
        <Text style={styles.hint}>{emptyText}</Text>
      )}
    </Field>
  );
}
// oxlint-disable-next-line complexity -- Notification target editor coordinates private/group search, mention loading, and error states for the active draft target.
function LarkUserTargetEditor({
  serverId,
  client,
  connected,
  draft,
  target,
  size,
  identities,
  update,
}: {
  serverId: string;
  client: DaemonClient | null | undefined;
  connected: boolean;
  draft: ScheduleNotificationDraft;
  target: ScheduleNotificationTargetDraft;
  size: ControlSize;
  identities: Option[];
  update: (patch: Partial<ScheduleNotificationTargetDraft>) => void;
}) {
  const groupSearchSupported = useHostFeature(serverId, "larkPersonalGroupSearch");
  const contactSearchSupported = useHostFeature(serverId, "larkPersonalContactSearch");
  const p2pChatSupported = useHostFeature(serverId, "larkPersonalP2PChat");
  const chatMembersSupported = useHostFeature(serverId, "larkPersonalChatMembers");
  const [recipientQuery, setRecipientQuery] = useState("");
  const [recipientSearch, setRecipientSearch] = useState<{
    users: RecipientUser[];
    groups: RecipientGroup[];
    notice: string | null;
  } | null>(null);
  const [recipientError, setRecipientError] = useState<string | null>(null);
  const [searchingRecipient, setSearchingRecipient] = useState(false);
  const [resolvingRecipient, setResolvingRecipient] = useState(false);
  const [members, setMembers] = useState<RecipientUser[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const searchGeneration = useRef(0);
  const p2pGeneration = useRef(0);
  const membersGeneration = useRef(0);
  const scopeRef = useRef({
    client,
    serverId,
    identityId: draft.identityId,
    targetId: target.id,
  });
  scopeRef.current = { client, serverId, identityId: draft.identityId, targetId: target.id };
  const sameScope = useCallback(
    (identityId: string, targetId: string) => {
      const scope = scopeRef.current;
      return (
        scope.client === client &&
        scope.serverId === serverId &&
        scope.identityId === identityId &&
        scope.targetId === targetId
      );
    },
    [client, serverId],
  );
  const requestIdentity = useCallback(
    async (action: LarkUserIdentityAction) => {
      if (!client || !connected) throw new Error("主机未连接");
      return client.manageLarkUserIdentity(action);
    },
    [client, connected],
  );
  useEffect(() => {
    searchGeneration.current += 1;
    p2pGeneration.current += 1;
    setRecipientQuery("");
    setRecipientSearch(null);
    setRecipientError(null);
    setSearchingRecipient(false);
    setResolvingRecipient(false);
    return () => {
      searchGeneration.current += 1;
      p2pGeneration.current += 1;
    };
  }, [client, serverId, draft.identityId, target.id, target.chatType]);
  const groupChatId = target.chatType === "group" ? target.chatId.trim() : "";
  const loadMembers = useCallback(async () => {
    const current = ++membersGeneration.current;
    setMembers([]);
    setMembersError(null);
    setMembersLoading(false);
    if (!groupChatId || !chatMembersSupported) return;
    if (!/^\d+$/.test(groupChatId)) return;
    if (!client || !connected) {
      setMembersError("主机未连接");
      return;
    }
    const identityId = draft.identityId;
    const targetId = target.id;
    setMembersLoading(true);
    try {
      const response = await client.manageLarkUserIdentity({
        op: "chat_members",
        accountId: identityId,
        chatId: groupChatId,
      });
      if (current !== membersGeneration.current || !sameScope(identityId, targetId)) return;
      if (response.error) throw new Error(response.error);
      setMembers(
        (response.users ?? []).map((user) => ({
          id: user.id,
          name: user.name || user.id,
          email: user.email || undefined,
        })),
      );
    } catch (error) {
      if (current === membersGeneration.current && sameScope(identityId, targetId))
        setMembersError(failureText(error));
    } finally {
      if (current === membersGeneration.current) setMembersLoading(false);
    }
  }, [
    chatMembersSupported,
    client,
    connected,
    draft.identityId,
    groupChatId,
    sameScope,
    target.id,
  ]);
  useEffect(() => {
    void loadMembers();
    return () => {
      membersGeneration.current += 1;
    };
  }, [loadMembers]);
  const recipientOptions = useMemo(() => {
    if (!recipientSearch) return [];
    if (target.chatType === "group") {
      return recipientSearch.groups.map((group) => ({
        id: `group:${group.id}`,
        value: { kind: "group", ...group } as RecipientPick,
        label: group.name.trim() || group.id,
        description:
          group.name.trim() && group.name.trim() !== group.id ? `群聊 · ${group.id}` : "群聊",
      }));
    }
    return recipientSearch.users.map((user) => ({
      id: `user:${user.id}`,
      value: { kind: "user", ...user } as RecipientPick,
      label: user.name.trim() || user.id,
      description: [user.email?.trim(), "个人"].filter(Boolean).join(" · "),
    }));
  }, [recipientSearch, target.chatType]);
  const openP2P = useCallback(
    async (identityId: string, user: RecipientUser, self = false) => {
      if (!p2pChatSupported) {
        setRecipientError("请更新主机后按用户选择接收对象");
        return;
      }
      const current = ++p2pGeneration.current;
      setResolvingRecipient(true);
      setRecipientError(null);
      try {
        const response = await requestIdentity({
          op: "p2p_chat",
          accountId: identityId,
          userId: user.id,
        });
        if (current !== p2pGeneration.current || !sameScope(identityId, target.id)) return;
        if (response.error) throw new Error(response.error);
        const chatId = response.p2pChat?.id;
        if (!chatId || !/^\d+$/.test(chatId)) throw new Error("飞书未返回有效的私聊会话");
        update({
          chatType: "private",
          chatId,
          label: formatRecipientUserLabel(user, self),
          mentions: [],
        });
      } catch (error) {
        if (current === p2pGeneration.current && sameScope(identityId, target.id))
          setRecipientError(failureText(error));
      } finally {
        if (current === p2pGeneration.current) setResolvingRecipient(false);
      }
    },
    [p2pChatSupported, requestIdentity, sameScope, target.id, update],
  );
  const runSearch = useCallback(async () => {
    const normalized = recipientQuery.trim();
    if (!normalized) {
      setRecipientError("请输入姓名、邮箱、群名称或 ID");
      return;
    }
    if (!draft.identityId) {
      setRecipientError("请先选择发送身份");
      return;
    }
    if (!client || !connected) {
      setRecipientError("主机未连接");
      return;
    }
    if (!groupSearchSupported && !contactSearchSupported) {
      setRecipientError("请更新主机以按姓名、邮箱或群名称搜索接收对象");
      return;
    }
    const identityId = draft.identityId;
    const targetId = target.id;
    const current = ++searchGeneration.current;
    setSearchingRecipient(true);
    setRecipientError(null);
    setRecipientSearch(null);
    try {
      const result = await searchPersonalRecipients({
        request: requestIdentity,
        identityId,
        query: normalized,
        groupSearchSupported,
        contactSearchSupported,
      });
      if (current !== searchGeneration.current || !sameScope(identityId, targetId)) return;
      if (result.failures.length && !result.groups.length && !result.users.length) {
        setRecipientError(result.failures.join("；"));
        return;
      }
      const notices = [...result.failures, ...result.notices];
      setRecipientSearch({
        groups: result.groups,
        users: result.users,
        notice: notices.length ? notices.join("；") : null,
      });
    } catch (error) {
      if (current === searchGeneration.current && sameScope(identityId, targetId))
        setRecipientError(failureText(error));
    } finally {
      if (current === searchGeneration.current) setSearchingRecipient(false);
    }
  }, [
    client,
    connected,
    contactSearchSupported,
    draft.identityId,
    groupSearchSupported,
    recipientQuery,
    requestIdentity,
    sameScope,
    target.id,
  ]);
  const selectSelf = useCallback(async () => {
    const identityId = draft.identityId;
    if (!identityId) {
      setRecipientError("请先选择发送身份");
      return;
    }
    const account = identities.find(
      (identity) => identity.channel === "lark-user" && identity.id === identityId,
    );
    if (!account?.userId) {
      setRecipientError("发送身份信息不完整，请重新选择已登录的飞书账号");
      return;
    }
    if (!p2pChatSupported) {
      setRecipientError("请更新主机后使用「发给自己」");
      return;
    }
    let self: RecipientUser = {
      id: account.userId,
      name: account.name || account.userId,
      email: account.email,
    };
    if (!self.email && contactSearchSupported) {
      try {
        const response = await requestIdentity({
          op: "users",
          accountId: identityId,
          userIds: [self.id],
        });
        if (!sameScope(identityId, target.id)) return;
        const matched = response.users?.find((user) => user.id === self.id);
        if (matched)
          self = {
            id: self.id,
            name: matched.name || self.name,
            email: matched.email || self.email,
          };
      } catch {
        // Keep the account name when profile enrichment is unavailable.
      }
    }
    if (!sameScope(identityId, target.id)) return;
    await openP2P(identityId, self, true);
  }, [
    contactSearchSupported,
    draft.identityId,
    identities,
    openP2P,
    p2pChatSupported,
    requestIdentity,
    sameScope,
    target.id,
  ]);
  const pickRecipient = useCallback(
    (pick: RecipientPick) => {
      if (pick.kind === "group") {
        setRecipientError(null);
        update({
          chatType: "group",
          chatId: pick.id,
          label: formatRecipientGroupLabel(pick),
          mentions: [],
        });
        return;
      }
      void openP2P(draft.identityId, pick);
    },
    [draft.identityId, openP2P, update],
  );
  const triggerSearch = useCallback(() => {
    void runSearch();
  }, [runSearch]);
  const triggerSelf = useCallback(() => {
    void selectSelf();
  }, [selectSelf]);
  const kindChanged = useCallback(
    (chatType: ScheduleNotificationChatType) => {
      if (chatType === target.chatType) return;
      setRecipientError(null);
      update({ chatType, chatId: "", label: "", mentions: [] });
    },
    [target.chatType, update],
  );
  const selectedMentionIds = useMemo(
    () => new Set(target.mentions.map((mention) => mention.id)),
    [target.mentions],
  );
  const toggleMention = useCallback(
    (user: RecipientUser) => {
      const exists = target.mentions.some((mention) => mention.id === user.id);
      const mentions: ScheduleNotificationMention[] = exists
        ? target.mentions.filter((mention) => mention.id !== user.id)
        : [...target.mentions, { id: user.id, name: user.name }];
      update({ mentions });
    },
    [target.mentions, update],
  );
  const searchLabel = target.chatType === "group" ? "查找群聊" : "查找用户";
  const selectionLabel = target.chatType === "group" ? "选择群聊" : "选择用户";
  let mentionSection: ReactNode = null;
  if (target.chatType === "group") {
    if (!target.chatId) {
      mentionSection = <Text style={styles.hint}>先选择群聊，再选择要 @ 的用户。</Text>;
    } else if (!chatMembersSupported) {
      mentionSection = <Text style={styles.hint}>请更新主机后在群聊中选择 @ 用户。</Text>;
    } else if (membersLoading) {
      mentionSection = <Text style={styles.hint}>正在读取群成员…</Text>;
    } else if (membersError) {
      mentionSection = (
        <View style={styles.actions}>
          <Text style={styles.error}>{membersError}</Text>
          <Button
            variant="secondary"
            onPress={() => void loadMembers()}
            testID="schedule-notification-members-retry"
          >
            重试读取
          </Button>
        </View>
      );
    } else {
      mentionSection = (
        <MentionChecklist
          key={`${target.id}:${target.chatId}`}
          users={members}
          selectedIds={selectedMentionIds}
          onToggle={toggleMention}
          testID="schedule-notification-group-mentions"
          emptyText="未读取到可选群成员。"
        />
      );
    }
  }
  return (
    <>
      <Choice
        label="会话类型"
        value={target.chatType}
        options={CHAT_TYPES}
        onChange={kindChanged}
        size="sm"
      />
      <Field label={searchLabel} hint="按姓名、邮箱、群名称或 ID 直接搜索；不会读取完整会话目录。">
        <FormTextInput
          size="sm"
          initialValue={recipientQuery}
          resetKey={`${draft.identityId}:${target.id}:${target.chatType}`}
          onChangeText={setRecipientQuery}
          onSubmitEditing={triggerSearch}
          returnKeyType="search"
          placeholder="姓名、邮箱、群名称或 ID"
          testID="schedule-notification-search"
        />
        <View style={styles.actions}>
          <Button
            variant="secondary"
            disabled={
              !draft.identityId ||
              !connected ||
              searchingRecipient ||
              !(groupSearchSupported || contactSearchSupported)
            }
            onPress={triggerSearch}
            testID="schedule-notification-search-button"
          >
            {searchingRecipient ? "查找中…" : "查找"}
          </Button>
          {target.chatType === "private" ? (
            <Button
              variant="secondary"
              disabled={!draft.identityId || !connected || resolvingRecipient}
              onPress={triggerSelf}
              testID="schedule-notification-self"
            >
              {resolvingRecipient ? "处理中…" : "发给自己"}
            </Button>
          ) : null}
        </View>
        {!p2pChatSupported ? (
          <Text style={styles.hint}>请更新主机后按姓名/邮箱选择接收对象和使用「发给自己」。</Text>
        ) : null}
        {!groupSearchSupported || !contactSearchSupported ? (
          <Text style={styles.hint}>当前主机仅支持部分搜索，请更新主机以搜索全部接收对象。</Text>
        ) : null}
      </Field>
      {recipientError ? (
        <Text style={styles.error} testID="schedule-notification-recipient-error">
          {recipientError}
        </Text>
      ) : null}
      {recipientSearch?.notice ? <Text style={styles.hint}>{recipientSearch.notice}</Text> : null}
      {recipientSearch && recipientOptions.length === 0 && !searchingRecipient ? (
        <Text style={styles.hint}>没有匹配的接收对象，可修改关键词。</Text>
      ) : null}
      {recipientOptions.length > 0 ? (
        <SelectField
          label={selectionLabel}
          value={null}
          selectedDisplay={null}
          options={recipientOptions}
          onChange={pickRecipient}
          placeholder="从搜索结果中选择"
          emptyText="没有匹配的接收对象"
          size={size}
          disabled={resolvingRecipient}
          testID="schedule-notification-recipient-options"
        />
      ) : null}
      <Field
        label={target.chatType === "group" ? "群聊" : "用户"}
        hint={recipientFieldHint(target)}
      >
        <Text
          style={target.chatId ? styles.recipient : styles.hint}
          selectable
          testID="schedule-notification-recipient-label"
        >
          {target.chatId ? target.label || "已保存接收对象，请重新搜索选择" : "尚未选择"}
        </Text>
      </Field>
      {mentionSection}
    </>
  );
}
function LarkBotTargetEditor({
  draft,
  target,
  identities,
  botChats,
  botUsers,
  size,
  update,
}: {
  draft: ScheduleNotificationDraft;
  target: ScheduleNotificationTargetDraft;
  identities: Option[];
  botChats: (Option & { appId: string })[];
  botUsers: BotDirectoryUser[];
  size: ControlSize;
  update: (patch: Partial<ScheduleNotificationTargetDraft>) => void;
}) {
  const recipientInput = useRef<EditingTextInputHandle>(null);
  const identity = identities.find(
    (option) => option.channel === "lark-bot" && option.id === draft.identityId,
  );
  const appId = identity?.appId;
  const chatOptions = useMemo(
    () =>
      botChats
        .filter((chat) => chat.appId === appId)
        .map((chat) => ({ id: chat.id, value: chat.id, label: chat.label })),
    [appId, botChats],
  );
  const directoryUsers = useMemo(
    () => botUsers.filter((user) => user.appId === appId),
    [appId, botUsers],
  );
  const kindChanged = useCallback(
    (chatType: ScheduleNotificationChatType) => {
      if (chatType === target.chatType) return;
      update({ chatType, chatId: "", label: "", mentions: [] });
    },
    [target.chatType, update],
  );
  const chatSelected = useCallback(
    (chatId: string) => {
      const selected = botChats.find((chat) => chat.appId === appId && chat.id === chatId);
      recipientInput.current?.replaceText(chatId);
      update({ chatId, label: selected?.label ?? "" });
    },
    [appId, botChats, update],
  );
  const userSelected = useCallback(
    (userId: string) => {
      const user = directoryUsers.find((entry) => entry.id === userId);
      if (!user) return;
      recipientInput.current?.replaceText(user.id);
      update({ chatId: user.id, label: formatRecipientUserLabel(user), mentions: [] });
    },
    [directoryUsers, update],
  );
  const selectedMentionIds = useMemo(
    () => new Set(target.mentions.map((mention) => mention.id)),
    [target.mentions],
  );
  const toggleMention = useCallback(
    (user: RecipientUser) => {
      const exists = target.mentions.some((mention) => mention.id === user.id);
      const mentions: ScheduleNotificationMention[] = exists
        ? target.mentions.filter((mention) => mention.id !== user.id)
        : [...target.mentions, { id: user.id, name: user.name }];
      update({ mentions });
    },
    [target.mentions, update],
  );
  let selector: ReactNode = null;
  if (target.chatType === "private" && directoryUsers.length > 0) {
    selector = (
      <SelectField
        label="选择用户"
        value={directoryUsers.some((user) => user.id === target.chatId) ? target.chatId : null}
        selectedDisplay={target.chatId ? { label: target.label || target.chatId } : null}
        options={directoryUsers.map((user) => ({
          id: user.id,
          value: user.id,
          label: formatRecipientUserLabel(user),
        }))}
        onChange={userSelected}
        placeholder="选择机器人通讯录中的用户"
        emptyText="机器人通讯录暂无用户"
        size={size}
        testID="schedule-notification-bot-user"
      />
    );
  } else if (target.chatType === "group" && chatOptions.length > 0) {
    selector = (
      <SelectField
        label="选择群聊"
        value={chatOptions.some((chat) => chat.id === target.chatId) ? target.chatId : null}
        selectedDisplay={target.chatId ? { label: target.label || target.chatId } : null}
        options={chatOptions}
        onChange={chatSelected}
        placeholder="选择群聊"
        emptyText="没有可用群聊"
        size={size}
        testID="schedule-notification-bot-chat"
      />
    );
  }
  return (
    <>
      <Choice
        label="会话类型"
        value={target.chatType}
        options={CHAT_TYPES}
        onChange={kindChanged}
        size="sm"
      />
      {selector}
      <Field label="接收对象 ID" hint={recipientHint("lark-bot", target.chatType)}>
        <FormTextInput
          ref={recipientInput}
          size={size}
          key={`${draft.identityId}:${target.id}:${target.chatType}`}
          initialValue={target.chatId}
          onChangeText={(chatId) => update({ chatId, label: "" })}
          autoCapitalize="none"
          autoCorrect={false}
          testID="schedule-notification-recipient"
        />
      </Field>
      {target.chatType === "group" ? (
        <MentionChecklist
          key={`${draft.identityId}:${target.id}`}
          users={directoryUsers}
          selectedIds={selectedMentionIds}
          onToggle={toggleMention}
          testID="schedule-notification-group-mentions"
          emptyText="机器人通讯录暂无用户，无法选择 @ 用户。"
        />
      ) : null}
    </>
  );
}
function WecomTargetEditor({
  draft,
  target,
  size,
  update,
}: {
  draft: ScheduleNotificationDraft;
  target: ScheduleNotificationTargetDraft;
  size: ControlSize;
  update: (patch: Partial<ScheduleNotificationTargetDraft>) => void;
}) {
  const kindChanged = useCallback(
    (chatType: ScheduleNotificationChatType) => {
      if (chatType === target.chatType) return;
      update({ chatType, chatId: "", label: "", mentions: [] });
    },
    [target.chatType, update],
  );
  return (
    <>
      <Choice
        label="会话类型"
        value={target.chatType}
        options={CHAT_TYPES}
        onChange={kindChanged}
        size="sm"
      />
      <Field label="接收对象 ID" hint={recipientHint("wecom", target.chatType)}>
        <FormTextInput
          size={size}
          key={`${draft.identityId}:${target.id}:${target.chatType}`}
          initialValue={target.chatId}
          onChangeText={(chatId) => update({ chatId, label: "" })}
          autoCapitalize="none"
          autoCorrect={false}
          testID="schedule-notification-recipient"
        />
      </Field>
    </>
  );
}
function NotificationTargetsFields({
  serverId,
  client,
  connected,
  draft,
  targets,
  identities,
  botChats,
  botUsers,
  size,
  onTargetsChange,
}: TargetListProps) {
  const [editingTargetId, setEditingTargetId] = useState<string | null>(null);
  const updateTarget = useCallback(
    (id: string, patch: Partial<ScheduleNotificationTargetDraft>) => {
      onTargetsChange(
        targets.map((target) => (target.id === id ? { ...target, ...patch } : target)),
      );
    },
    [onTargetsChange, targets],
  );
  const removeTarget = useCallback(
    (id: string) => {
      onTargetsChange(targets.filter((target) => target.id !== id));
      setEditingTargetId((current) => (current === id ? null : current));
    },
    [onTargetsChange, targets],
  );
  const addTarget = useCallback(() => {
    if (targets.length >= MAX_TARGETS) return;
    const target = createScheduleNotificationTarget();
    onTargetsChange([...targets, target]);
    setEditingTargetId(target.id);
  }, [onTargetsChange, targets]);
  return (
    <Field
      label="通知方"
      hint="可添加多个通知方；每个通知方单独选择私聊或群聊，群聊可选择要 @ 的用户。"
      testID="schedule-notification-targets"
    >
      {targets.length === 0 ? (
        <Text style={styles.hint}>尚未添加通知方，点击「添加通知方」开始配置。</Text>
      ) : (
        <View style={styles.targetList}>
          {targets.map((target, index) => {
            const editing = editingTargetId === target.id;
            let editor: ReactNode = null;
            if (editing) {
              if (draft.channel === "lark-user") {
                editor = (
                  <LarkUserTargetEditor
                    serverId={serverId}
                    client={client}
                    connected={connected}
                    draft={draft}
                    target={target}
                    size={size}
                    identities={identities}
                    update={(patch) => updateTarget(target.id, patch)}
                  />
                );
              } else if (draft.channel === "lark-bot") {
                editor = (
                  <LarkBotTargetEditor
                    draft={draft}
                    target={target}
                    identities={identities}
                    botChats={botChats}
                    botUsers={botUsers}
                    size={size}
                    update={(patch) => updateTarget(target.id, patch)}
                  />
                );
              } else {
                editor = (
                  <WecomTargetEditor
                    draft={draft}
                    target={target}
                    size={size}
                    update={(patch) => updateTarget(target.id, patch)}
                  />
                );
              }
            }
            return (
              <View
                key={target.id}
                style={styles.targetRow}
                testID={`schedule-notification-target-${index}`}
              >
                <View style={styles.targetHeader}>
                  <Text
                    selectable
                    style={styles.text}
                    testID={`schedule-notification-target-summary-${index}`}
                  >
                    {index + 1}. {summarizeTarget(target)}
                  </Text>
                  <View style={styles.actions}>
                    {!editing ? (
                      <Button
                        variant="secondary"
                        onPress={() => setEditingTargetId(target.id)}
                        testID={`schedule-notification-target-edit-${index}`}
                      >
                        编辑
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      onPress={() => removeTarget(target.id)}
                      testID={`schedule-notification-target-delete-${index}`}
                    >
                      删除
                    </Button>
                  </View>
                </View>
                {editing ? (
                  <View style={styles.targetEditor} testID="schedule-notification-target-editor">
                    {editor}
                    <View style={styles.actions}>
                      <Button
                        variant="secondary"
                        onPress={() => setEditingTargetId(null)}
                        testID="schedule-notification-target-done"
                      >
                        完成编辑
                      </Button>
                    </View>
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      )}
      <Button
        variant="secondary"
        disabled={targets.length >= MAX_TARGETS}
        onPress={addTarget}
        testID="schedule-notification-target-add"
      >
        添加通知方
      </Button>
    </Field>
  );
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
  const targetsSupported = useHostFeature(serverId, "scheduleNotificationTargets");
  const [identities, setIdentities] = useState<Option[]>([]);
  const [botChats, setBotChats] = useState<(Option & { appId: string })[]>([]);
  const [botUsers, setBotUsers] = useState<BotDirectoryUser[]>([]);
  const [loadErrors, setLoadErrors] = useState<Record<string, string>>({});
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
    (identityId: string) => change({ identityId, targets: [] }),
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
  useEffect(() => {
    let alive = true;
    setIdentities([]);
    setBotChats([]);
    setBotUsers([]);
    setLoadErrors({});
    if (!client || !supported || !targetsSupported) return;
    void Promise.allSettled([
      client.manageLarkUserIdentity({ op: "list" }),
      client.getLarkChannelStatus(),
      client.manageWecomChannel({ action: "list" }),
    ]).then(
      // oxlint-disable-next-line complexity -- Resolves channel identities, bot directories, and account load errors together.
      ([users, bots, wecom]) => {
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
              userId: account.userId,
              name: account.name || account.id,
              email: account.email,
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
          setBotUsers(
            (bots.value.status?.directory?.users ?? []).map((user) => ({
              id: user.openId,
              name: user.displayName || user.openId,
              email: user.email || undefined,
              appId: user.appId,
            })),
          );
        } else
          errors["lark-bot"] =
            bots.status === "rejected"
              ? String(bots.reason)
              : (bots.value.error ?? "加载机器人失败");
        if (wecom.status === "fulfilled" && !wecom.value.error)
          options.push(
            ...wecom.value.bots.map((bot) => ({
              id: bot.botKey,
              label:
                (bot.config.name || bot.config.botId) + (bot.config.enabled ? "" : " · 已停用"),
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
      },
    );
    return () => {
      alive = false;
    };
  }, [client, serverId, supported, targetsSupported]);
  if (!supported)
    return (
      <Field label="结果通知" hint="请更新主机以使用飞书或企业微信结果通知">
        <Text style={styles.hint}>当前主机不支持结果通知</Text>
      </Field>
    );
  if (!targetsSupported)
    return (
      <Field label="结果通知" hint="请更新主机以使用多通知方结果通知">
        <Text style={styles.hint}>当前主机不支持多通知方结果通知</Text>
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
          {draft.identityId ? (
            <NotificationTargetsFields
              key={`${serverId}:${draft.channel}:${draft.identityId}`}
              serverId={serverId}
              client={client}
              connected={connected}
              draft={draft}
              targets={draft.targets}
              identities={identities}
              botChats={botChats}
              botUsers={botUsers}
              size={size}
              onTargetsChange={(targets) => change({ targets })}
            />
          ) : (
            <Field label="通知方" hint="请先选择发送身份。">
              <Text style={styles.hint}>选择发送身份后添加通知方</Text>
            </Field>
          )}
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
  actions: { flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" },
  preview: {
    gap: 8,
    padding: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 8,
  },
  text: { color: theme.colors.foreground, fontSize: 13 },
  recipient: { color: theme.colors.foreground, fontSize: 13 },
  hint: { color: theme.colors.foregroundMuted, fontSize: 12 },
  error: { color: theme.colors.destructive, fontSize: 12 },
  targetList: { gap: 10 },
  targetRow: {
    gap: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 8,
  },
  targetHeader: { gap: 8 },
  targetEditor: { gap: 12 },
  optionList: { gap: 4 },
  optionRow: { gap: 8, paddingVertical: 4, paddingHorizontal: 4 },
  optionText: { flex: 1, gap: 2 },
}));
