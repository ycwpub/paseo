/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop, react/jsx-max-depth -- Controls bind the selected account, message and draft. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ScrollView,
  Text,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import {
  AtSign,
  Bot,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Contact,
  History,
  Inbox,
  MessageCircle,
  MessagesSquare,
  SlidersHorizontal,
  UserRound,
  Users,
  X,
} from "lucide-react-native";
import { withUnistyles } from "react-native-unistyles";
import type {
  LarkWorkbenchAction,
  LarkWorkbenchConfig,
  LarkWorkbenchContact,
  LarkWorkbenchConversation,
  LarkWorkbenchCounts,
  LarkWorkbenchMatter,
  LarkWorkbenchMessage,
  LarkWorkbenchProfile,
  LarkWorkbenchResponse,
  LarkWorkbenchSyncStatus,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight as Pressable } from "@/components/ui/press-highlight";
import type { Theme } from "@/styles/theme";
import { formatSystemDateTime } from "@/utils/system-clock";
import {
  draftKey,
  filterWorkbenchMatters,
  filterWorkbenchMessages,
  mergeWorkbenchMessages,
  navigationItems,
  type WorkbenchView,
  type WorkbenchMessageQuery,
} from "./model";
import { useWorkbenchStyles } from "./styles";
import { useWorkbenchLocalReady, useWorkbenchLocalState } from "./local-state";
import { WorkbenchResizeHandle } from "./resize-handle";
import { WorkbenchAvatar, WorkbenchIdentity, WorkbenchProfileCard } from "./people";
import { WorkbenchContacts } from "./contacts";

const navigationIconActive = (theme: Theme) => ({ color: theme.colors.accent });
const navigationIconIdle = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const NAVIGATION_ICONS = {
  all: withUnistyles(Inbox),
  contacts: withUnistyles(Contact),
  history: withUnistyles(History),
  private: withUnistyles(MessageCircle),
  mention: withUnistyles(AtSign),
  meeting: withUnistyles(CalendarClock),
  bot_private: withUnistyles(Bot),
  watched_group: withUnistyles(Users),
  watched_user: withUnistyles(UserRound),
  messages: withUnistyles(MessagesSquare),
};
const ThemedX = withUnistyles(X);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronUp = withUnistyles(ChevronUp);

function shortFollowLabel(name: string) {
  return Array.from(name.trim()).slice(0, 4).join("");
}

function filterSummary(input: {
  search: string;
  filter: WorkbenchView;
  status: "pending" | "completed" | "any";
  range: number;
  grouped: boolean;
}) {
  const parts: string[] = [];
  if (input.search.trim()) parts.push(`搜索：${input.search.trim()}`);
  if (input.filter !== "all" && input.filter !== "history") {
    const item = navigationItems.find((entry) => entry.id === input.filter);
    if (item) parts.push(item.label);
  }
  if (input.filter === "history") parts.push("历史事项");
  else if (input.status === "completed") parts.push("已完成");
  else if (input.status === "any") parts.push("所有状态");
  if (input.range) parts.push(`最近 ${input.range} 天`);
  if (input.grouped) parts.push("按会话分组");
  return parts.join(" · ") || "未完成 · 全部时间";
}

function NavigationItem({
  id,
  label,
  active,
  count,
  onPress,
}: {
  id: WorkbenchView;
  label: string;
  active: boolean;
  count?: number;
  onPress: () => void;
}) {
  const styles = useWorkbenchStyles();
  const Icon = NAVIGATION_ICONS[id] ?? NAVIGATION_ICONS.all;
  return (
    <Pressable
      highlightStyle={styles.selected}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      testID={`workbench-nav-${id}`}
      onPress={onPress}
      style={[styles.navigationItem, active && styles.selected]}
    >
      <Icon size={18} uniProps={active ? navigationIconActive : navigationIconIdle} />
      {count !== undefined ? (
        <Text style={[styles.navigationCount, active && styles.navigationCountActive]}>
          {count}
        </Text>
      ) : null}
    </Pressable>
  );
}

export type WorkbenchRequest = (action: LarkWorkbenchAction) => Promise<LarkWorkbenchResponse>;
interface InboxProps {
  serverId: string;
  accountId: string;
  config: LarkWorkbenchConfig;
  messages: LarkWorkbenchMessage[];
  followedMessages?: LarkWorkbenchMessage[];
  matters?: LarkWorkbenchMatter[];
  followedMatters?: LarkWorkbenchMatter[];
  contacts?: LarkWorkbenchContact[];
  conversations: LarkWorkbenchConversation[];
  profiles?: LarkWorkbenchProfile[];
  counts?: LarkWorkbenchCounts;
  sync?: LarkWorkbenchSyncStatus;
  tasks?: LarkWorkbenchResponse["tasks"];
  request: WorkbenchRequest;
  onRefresh: () => void;
  onOpenAgent: (agentId: string) => void;
  renderAgentOutput?: (agentId: string) => ReactNode;
  onConfigureConversation?: (conversation: LarkWorkbenchConversation) => void;
  onLoadMore?: () => void;
  hasMore?: boolean;
  busy?: boolean;
  onQueryChange?: (query: WorkbenchMessageQuery) => void;
}
export function WorkbenchInbox(props: InboxProps) {
  return <AccountInbox key={`${props.serverId}:${props.accountId}`} {...props} />;
}

// oxlint-disable-next-line complexity -- This layout composes independent navigation, source and AI states.
function AccountInbox(props: InboxProps) {
  const styles = useWorkbenchStyles();
  const width = useWindowDimensions().width;
  const compact = width < 1100;
  const [listWidth, setListWidth] = useState(300);
  const [sourceFlex, setSourceFlex] = useState(1);
  const [filter, setFilter] = useState<WorkbenchView>("all");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"pending" | "completed" | "any">("pending");
  const onQueryChange = props.onQueryChange;
  useEffect(() => {
    if (filter === "contacts") return;
    let completed: boolean | undefined;
    if (filter === "history") completed = true;
    else if (filter !== "messages" && filter !== "bot_private" && status !== "any")
      completed = status === "completed";
    onQueryChange?.({
      filter: filter === "history" ? "all" : filter,
      completed,
      search: search.trim() || undefined,
    });
  }, [filter, status, search, onQueryChange]);
  const [follow, setFollow] = useState<{ chatId?: string; senderId?: string }>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedMatterId, setSelectedMatterId] = useState<string | null>(null);
  const [panel, setPanel] = useState<"source" | "ai">("source");
  const [detailExpanded, setDetailExpanded] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [checkedMatters, setCheckedMatters] = useState<string[]>([]);
  const matterMode =
    props.matters !== undefined && filter !== "messages" && filter !== "bot_private";
  const [range, setRange] = useState(0);
  const [grouped, setGrouped] = useState(false);
  const [addFollow, setAddFollow] = useState(false);
  useEffect(() => {
    setDetailExpanded(false);
  }, [selectedId]);
  const [sources, setSources] = useState<LarkWorkbenchMessage[]>([]);
  const matterSelection = useRef(0);
  const [person, setPerson] =
    useState<Pick<LarkWorkbenchProfile, "userId" | "name" | "avatarUrl">>();
  const openProfile = useCallback((userId: string, name: string, avatarUrl?: string) => {
    setPerson({ userId, name, avatarUrl });
  }, []);
  const profiles = new Map(
    (props.profiles ?? [])
      .filter((profile) => profile.accountId === props.accountId)
      .map((profile) => [profile.userId, profile]),
  );
  function sender(message: LarkWorkbenchMessage) {
    const profile = profiles.get(message.senderId);
    return {
      userId: message.senderId,
      name: profile?.name || message.senderName || message.senderId,
      avatarUrl: profile?.avatarUrl || message.senderAvatarUrl,
    };
  }
  // oxlint-disable-next-line complexity -- Resolves chat, counterparty and private-chat guard in one identity.
  function chatIdentity(
    message: Pick<
      LarkWorkbenchMessage,
      "accountId" | "chatId" | "chatType" | "outbound" | "senderId" | "chatName" | "senderAvatarUrl"
    >,
    interactive = true,
  ) {
    const chat = props.conversations.find(
      (entry) => entry.accountId === props.accountId && entry.chatId === message.chatId,
    );
    const counterpartId =
      chat?.counterpartId ||
      (message.chatType === "private" && !message.outbound ? message.senderId : undefined);
    const counterpart = counterpartId ? profiles.get(counterpartId) : undefined;
    const name =
      (message.chatType === "private" ? counterpart?.name : undefined) ||
      chat?.name ||
      message.chatName ||
      message.chatId;
    const avatarUrl =
      chat?.avatarUrl ||
      counterpart?.avatarUrl ||
      (message.chatType === "private" && !message.outbound ? message.senderAvatarUrl : undefined);
    return (
      <WorkbenchIdentity
        name={name}
        avatarUrl={avatarUrl}
        onPress={
          interactive && message.chatType === "private" && counterpartId
            ? () => openProfile(counterpartId, name, avatarUrl)
            : undefined
        }
      />
    );
  }
  const recordSources = useCallback(
    (messages: LarkWorkbenchMessage[]) =>
      setSources((old) => mergeWorkbenchMessages(old, messages)),
    [],
  );
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const selected =
    props.messages.find((message) => message.id === selectedId) ??
    sources.find((message) => message.id === selectedId);
  const knownMessages = Array.from(
    new Map([...props.messages, ...sources].map((message) => [message.id, message])).values(),
  );
  const matterList = props.matters ?? [];
  const selectedMatter = matterMode
    ? matterList.find((matter) => matter.id === selectedMatterId)
    : undefined;
  const linkedMatterMessages = selectedMatter
    ? knownMessages
        .filter((message) => selectedMatter.messageIds.includes(message.messageId))
        .sort((a, b) => a.createTime - b.createTime)
    : undefined;
  const conversation = props.conversations.find((chat) => chat.chatId === selected?.chatId);
  const cutoff = range ? Date.now() - range * 86400000 : 0;
  const visible = filterWorkbenchMessages(props.messages, {
    accountId: props.accountId,
    ...follow,
    search,
    profiles: props.profiles,
    conversations: props.conversations,
  }).filter((message) => {
    if (cutoff && message.createTime < cutoff) return false;
    if (filter === "contacts") return false;
    if (filter === "bot_private")
      return !message.outbound && message.chatType === "private" && message.senderType === "bot";
    if (filter === "messages") return true;
    if (filter === "history") return message.completed && message.categories.length > 0;
    if (!(filter === "all" ? message.categories.length > 0 : message.categories.includes(filter)))
      return false;
    return status === "any" || message.completed === (status === "completed");
  });
  const visibleMatters = filterWorkbenchMatters(matterList, {
    accountId: props.accountId,
    ...follow,
  }).filter((matter) => {
    if (cutoff && matter.lastMessageAt < cutoff) return false;
    if (filter === "contacts") return false;
    if (filter === "history") return matter.completed && matter.categories.length > 0;
    if (filter === "all") return matter.categories.length > 0;
    if (filter === "messages" || filter === "bot_private") return false;
    if (!matter.categories.includes(filter)) return false;
    return status === "any" || matter.completed === (status === "completed");
  });
  const topGroupVisible =
    filter !== "contacts" && !follow.chatId && !follow.senderId && !search.trim();
  const topMatters =
    topGroupVisible && matterMode
      ? (props.followedMatters ?? []).filter((matter) => {
          if (matter.accountId !== props.accountId) return false;
          if (cutoff && matter.lastMessageAt < cutoff) return false;
          if (filter === "history") return matter.completed && matter.categories.length > 0;
          if (filter === "all") return matter.categories.length > 0;
          if (!matter.categories.includes(filter)) return false;
          return status === "any" || matter.completed === (status === "completed");
        })
      : [];
  const topMessages =
    topGroupVisible && !matterMode
      ? (props.followedMessages ?? []).filter((message) => {
          if (message.accountId !== props.accountId) return false;
          if (cutoff && message.createTime < cutoff) return false;
          if (filter === "bot_private")
            return (
              !message.outbound && message.chatType === "private" && message.senderType === "bot"
            );
          if (filter === "messages") return true;
          if (filter === "history") return message.completed && message.categories.length > 0;
          if (
            !(filter === "all"
              ? message.categories.length > 0
              : message.categories.includes(filter))
          )
            return false;
          return status === "any" || message.completed === (status === "completed");
        })
      : [];
  const topMatterIds = new Set(topMatters.map((matter) => matter.id));
  const topMessageIds = new Set(topMessages.map((message) => message.id));
  const mainMessages = visible.filter((message) => !topMessageIds.has(message.id));
  const mainMatters = visibleMatters.filter((matter) => !topMatterIds.has(matter.id));
  const rows = grouped
    ? mainMessages
        .slice()
        .sort((a, b) => a.chatId.localeCompare(b.chatId) || b.createTime - a.createTime)
    : mainMessages;
  const matterRows = grouped
    ? mainMatters
        .slice()
        .sort((a, b) => a.chatId.localeCompare(b.chatId) || b.lastMessageAt - a.lastMessageAt)
    : mainMatters;
  const selectedMessages = mainMessages.filter(
    (message) => checked.includes(message.id) && message.categories.length > 0,
  );
  const selectedMatters = mainMatters.filter((matter) => checkedMatters.includes(matter.id));
  const users = new Map<string, { id: string; value: string; label: string }>();
  const addUser = (userId: string, name?: string) => {
    if (!/^\d+$/u.test(userId)) return;
    const label = name || profiles.get(userId)?.name || userId;
    const existing = users.get(userId);
    if (!existing || (existing.label === userId && label !== userId))
      users.set(userId, { id: userId, value: userId, label });
  };
  for (const message of knownMessages) addUser(message.senderId, message.senderName);
  for (const profile of props.profiles ?? [])
    if (profile.accountId === props.accountId) addUser(profile.userId, profile.name);
  for (const matter of props.matters ?? []) {
    for (const senderId of matter.senderIds) addUser(senderId);
    if (matter.previewSenderId) addUser(matter.previewSenderId);
  }
  const availableUsers = Array.from(users.values());
  async function act(action: LarkWorkbenchAction) {
    setBusy(true);
    setError(null);
    try {
      if (action.op === "complete") {
        for (let index = 0; index < action.messageIds.length; index += 500) {
          const result = await props.request({
            ...action,
            messageIds: action.messageIds.slice(index, index + 500),
          });
          if (result.error) throw new Error(result.error);
        }
      } else if (action.op === "complete_matter") {
        for (let index = 0; index < action.matterIds.length; index += 500) {
          const result = await props.request({
            ...action,
            matterIds: action.matterIds.slice(index, index + 500),
          });
          if (result.error) throw new Error(result.error);
        }
      } else {
        const result = await props.request(action);
        if (result.error) throw new Error(result.error);
      }
      if (alive.current) props.onRefresh();
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function selectMatter(matter: LarkWorkbenchMatter) {
    const token = ++matterSelection.current;
    setSelectedMatterId(matter.id);
    setSelectedId(null);
    setPanel("source");
    setError(null);
    const cached = knownMessages.filter((message) => matter.messageIds.includes(message.messageId));
    const cachedIds = new Set(cached.map((message) => message.messageId));
    const missing = matter.messageIds.filter((id) => !cachedIds.has(id));
    let fetched: LarkWorkbenchMessage[] = [];
    if (missing.length) {
      setBusy(true);
      try {
        for (let index = 0; index < missing.length; index += 500) {
          const response = await props.request({
            op: "messages",
            accountId: props.accountId,
            filter: "messages",
            messageIds: missing.slice(index, index + 500),
            limit: 500,
          });
          if (!alive.current || token !== matterSelection.current) return;
          if (response.error) throw new Error(response.error);
          fetched.push(...(response.messages ?? []));
        }
        recordSources(fetched);
      } catch (reason) {
        if (alive.current && token === matterSelection.current)
          setError(reason instanceof Error ? reason.message : String(reason));
        return;
      } finally {
        if (alive.current) setBusy(false);
      }
    }
    if (!alive.current || token !== matterSelection.current) return;
    const latest = [...cached, ...fetched].sort((a, b) => b.createTime - a.createTime)[0];
    if (latest) setSelectedId(latest.id);
    else setError("事项关联的消息尚未缓存或已不可访问。");
  }
  function selectSourceMessage(message: LarkWorkbenchMessage) {
    if (selectedMatter && !selectedMatter.messageIds.includes(message.messageId))
      setSelectedMatterId(null);
    setSelectedId(message.id);
    setPanel("source");
  }
  async function locateSource(messageId: string) {
    const current = knownMessages.find((message) => message.messageId === messageId);
    if (current) {
      selectSourceMessage(current);
      return;
    }
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const response = await props.request({
          op: "messages",
          accountId: props.accountId,
          chatId: selected.chatId,
          threadId: selected.threadId,
          filter: "messages",
          cursor,
          limit: 500,
        });
        if (!alive.current) return;
        if (response.error) throw new Error(response.error);
        recordSources(response.messages ?? []);
        const source = response.messages?.find((message) => message.messageId === messageId);
        if (source) {
          selectSourceMessage(source);
          return;
        }
        if (!response.hasMore || !response.cursor) break;
        cursor = response.cursor;
      }
      setError("该来源消息尚未加载或已不可访问，请读取此会话历史后重试。");
    } catch (reason) {
      if (alive.current) setError(String(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const watchedUsers = (props.config.watchedUserIds ?? []).map((id) => ({
    id,
    name:
      profiles.get(id)?.name ||
      props.messages.find(
        (message) => message.accountId === props.accountId && message.senderId === id,
      )?.senderName ||
      id,
    avatarUrl:
      profiles.get(id)?.avatarUrl ||
      props.messages.find(
        (message) => message.accountId === props.accountId && message.senderId === id,
      )?.senderAvatarUrl,
  }));
  const watchedBots = (props.contacts ?? [])
    .filter(
      (contact) =>
        contact.accountId === props.accountId && contact.kind === "bot" && contact.followed,
    )
    .map((contact) => ({
      id: contact.id,
      name: contact.name,
      avatarUrl: contact.avatarUrl,
    }));
  for (const id of props.config.watchedBotIds ?? []) {
    if (!watchedBots.some((bot) => bot.id === id))
      watchedBots.push({
        id,
        name: profiles.get(id)?.name || id,
        avatarUrl: profiles.get(id)?.avatarUrl,
      });
  }
  const watchedGroups = props.conversations
    .filter(
      (chat) =>
        chat.accountId === props.accountId &&
        chat.chatType === "group" &&
        !(props.config.excludedWatchedChatIds ?? []).includes(chat.chatId) &&
        ((props.config.watchedChatIds ?? []).includes(chat.chatId) ||
          (chat.membersComplete &&
            chat.memberCount !== undefined &&
            props.config.watchedGroupRule?.maxMemberCount != null &&
            chat.memberCount < props.config.watchedGroupRule.maxMemberCount &&
            chat.memberIds?.some((id) => props.config.watchedGroupRule?.userIds.includes(id)))),
    )
    .map((chat) => ({
      accountId: chat.accountId,
      chatId: chat.chatId,
      chatType: chat.chatType,
      name: chat.name,
      avatarUrl: chat.avatarUrl,
      manual: (props.config.watchedChatIds ?? []).includes(chat.chatId),
    }));
  for (const id of props.config.watchedChatIds ?? []) {
    if (
      !(props.config.excludedWatchedChatIds ?? []).includes(id) &&
      !watchedGroups.some((chat) => chat.chatId === id)
    )
      watchedGroups.push({
        accountId: props.accountId,
        chatId: id,
        chatType: "group",
        name: id,
        avatarUrl: undefined,
        manual: true,
      });
  }
  const detail = selected ? (
    <>
      <View style={styles.detailHeader}>
        <Pressable
          highlightStyle={styles.selected}
          accessibilityRole="button"
          accessibilityLabel={detailExpanded ? "收起消息信息" : "展开消息信息"}
          accessibilityState={{ expanded: detailExpanded }}
          testID="workbench-detail-toggle"
          onPress={() => setDetailExpanded((value) => !value)}
          style={styles.detailHeaderToggle}
        >
          {chatIdentity(selected, false)}
          {detailExpanded ? (
            <ThemedChevronUp size={14} uniProps={navigationIconIdle} />
          ) : (
            <ThemedChevronDown size={14} uniProps={navigationIconIdle} />
          )}
        </Pressable>
        <View style={styles.detailHeaderActions}>
          {selectedMatter ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onPress={() =>
                void act({
                  op: "complete_matter",
                  accountId: props.accountId,
                  matterIds: [selectedMatter.id],
                  completed: !selectedMatter.completed,
                })
              }
            >
              {selectedMatter.completed ? "恢复事项为未完成" : "标记事项已完成"}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onPress={() =>
                void act({
                  op: "complete",
                  accountId: props.accountId,
                  messageIds: [selected.messageId],
                  completed: !selected.completed,
                })
              }
            >
              {selected.completed ? "恢复为未完成" : "标记已完成"}
            </Button>
          )}
          {props.onConfigureConversation && conversation ? (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => props.onConfigureConversation?.(conversation)}
            >
              会话设置
            </Button>
          ) : null}
        </View>
      </View>
      {detailExpanded ? (
        <View style={styles.detailSummary}>
          <Text style={styles.muted}>
            当前账号：{props.accountId} ·{" "}
            {selected.threadId ? `话题 ${selected.threadId}` : "当前会话"}
          </Text>
          {compact ? (
            <View style={styles.row}>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => {
                  setSelectedId(null);
                  setSelectedMatterId(null);
                }}
              >
                返回列表
              </Button>
              <Button size="sm" variant="ghost" onPress={() => setPanel("source")}>
                原始消息
              </Button>
              <Button size="sm" variant="ghost" onPress={() => setPanel("ai")}>
                AI 面板
              </Button>
            </View>
          ) : null}
          {selectedMatter ? (
            <Text style={styles.title}>
              事项 · {selectedMatter.messageCount} 条消息 · {selectedMatter.subMatters.length}{" "}
              个子事项
            </Text>
          ) : null}
          <Text style={styles.muted}>阅读、回复与 AI 处理不会自动完成事项。</Text>
          {props.tasks
            ?.filter(
              (task) =>
                task.accountId === props.accountId &&
                task.chatId === selected.chatId &&
                (selectedMatter
                  ? selectedMatter.messageIds.includes(task.messageId)
                  : task.messageId === selected.messageId),
            )
            .map((task) => (
              <View key={task.id} style={styles.row}>
                <Text style={styles.muted}>自动任务：{task.status}</Text>
                {task.error ? <Text style={styles.error}>{task.error}</Text> : null}
                {task.agentId ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={() => props.onOpenAgent(task.agentId!)}
                  >
                    打开任务会话
                  </Button>
                ) : null}
              </View>
            ))}
        </View>
      ) : null}
      <View style={styles.body}>
        {!compact || panel === "source" ? (
          <SourcePanel
            key={`source:${selectedMatter?.id ?? selected.chatId}:${selected.threadId ?? ""}:${selected.id}`}
            {...props}
            selected={selected}
            matter={selectedMatter}
            matterMessages={linkedMatterMessages}
            onProfile={openProfile}
            onContext={recordSources}
            onSelectSource={(messageId) => void locateSource(messageId)}
            panelFlex={compact ? 1 : sourceFlex}
          />
        ) : null}
        {!compact ? (
          <WorkbenchResizeHandle
            value={sourceFlex}
            min={0.5}
            max={1.5}
            scale={2 / Math.max(520, width - listWidth - 150)}
            onChange={setSourceFlex}
            label="调整原始消息与 AI 列宽"
          />
        ) : null}
        {!compact || panel === "ai" ? (
          <AiPanel
            key={`ai:${selected.chatId}:${selected.threadId ?? ""}`}
            {...props}
            messages={matterMode ? knownMessages : props.messages}
            selected={selected}
            panelFlex={compact ? 1 : 2 - sourceFlex}
            onSelectSource={(id) => void locateSource(id)}
          />
        ) : null}
      </View>
    </>
  ) : (
    <View style={styles.content}>
      <Text style={styles.muted}>选择一条事项查看关联消息、发送回复或交给 AI 处理。</Text>
    </View>
  );
  return (
    <View style={styles.root} testID="lark-workbench-inbox">
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      <View style={styles.body}>
        {!compact ? (
          <ScrollView style={styles.navigation} contentContainerStyle={styles.navigationContent}>
            {navigationItems.map((item) => (
              <NavigationItem
                key={item.id}
                id={item.id}
                label={item.label}
                active={item.id === filter}
                count={
                  props.counts && item.id !== "contacts"
                    ? props.counts[item.id === "history" ? "completed" : item.id]
                    : undefined
                }
                onPress={() => {
                  setFilter(item.id);
                  setSelectedId(null);
                }}
              />
            ))}
          </ScrollView>
        ) : null}
        {!compact || !selected ? (
          <View
            style={
              compact
                ? styles.compactList
                : [styles.list, { width: Math.min(listWidth, width - 680) }]
            }
          >
            {compact ? (
              <ScrollView horizontal contentContainerStyle={styles.navigationContent}>
                {navigationItems.map((item) => (
                  <NavigationItem
                    key={item.id}
                    id={item.id}
                    label={item.label}
                    active={item.id === filter}
                    count={
                      props.counts && item.id !== "contacts"
                        ? props.counts[item.id === "history" ? "completed" : item.id]
                        : undefined
                    }
                    onPress={() => setFilter(item.id)}
                  />
                ))}
              </ScrollView>
            ) : null}
            {filter === "contacts" ? (
              <WorkbenchContacts
                config={props.config}
                contacts={props.contacts ?? []}
                busy={busy}
                onConfigure={(patch) =>
                  void act({ op: "configure", accountId: props.accountId, config: patch })
                }
                onViewMatters={(contact) => {
                  setFollow(
                    contact.kind === "group"
                      ? { chatId: contact.chatId ?? contact.id }
                      : { senderId: contact.id },
                  );
                  setFilter("all");
                  setSelectedId(null);
                }}
                onViewMessages={(contact) => {
                  setFollow(
                    contact.kind === "group"
                      ? { chatId: contact.chatId ?? contact.id }
                      : { senderId: contact.id },
                  );
                  setFilter(contact.kind === "bot" ? "bot_private" : "messages");
                  setSelectedId(null);
                }}
              />
            ) : (
              <>
                <View style={styles.toolbar} testID="workbench-followed">
                  <View style={styles.sectionHeader}>
                    <Text style={styles.title}>关注用户和群聊</Text>
                    <View style={styles.row}>
                      <Button
                        size="sm"
                        variant={follow.chatId || follow.senderId ? "secondary" : "ghost"}
                        onPress={() => setFollow({})}
                      >
                        全部
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => setAddFollow((value) => !value)}
                      >
                        添加关注
                      </Button>
                    </View>
                  </View>
                  {addFollow ? (
                    <>
                      <Text style={styles.muted}>选择当前已加载消息中的用户或当前账号群聊</Text>
                      <ScrollView style={styles.chooser}>
                        {availableUsers
                          .filter((user) => !(props.config.watchedUserIds ?? []).includes(user.id))
                          .map((user) => (
                            <Button
                              key={user.id}
                              variant="ghost"
                              disabled={busy}
                              onPress={() =>
                                void act({
                                  op: "configure",
                                  accountId: props.accountId,
                                  config: {
                                    watchedUserIds: [
                                      ...(props.config.watchedUserIds ?? []),
                                      user.id,
                                    ],
                                  },
                                })
                              }
                            >
                              添加用户 · {user.label}
                            </Button>
                          ))}
                        {props.conversations
                          .filter(
                            (chat) =>
                              chat.accountId === props.accountId &&
                              chat.chatType === "group" &&
                              !(props.config.watchedChatIds ?? []).includes(chat.chatId),
                          )
                          .map((chat) => (
                            <Button
                              key={chat.chatId}
                              variant="ghost"
                              disabled={busy}
                              onPress={() =>
                                void act({
                                  op: "configure",
                                  accountId: props.accountId,
                                  config: {
                                    watchedChatIds: [
                                      ...(props.config.watchedChatIds ?? []),
                                      chat.chatId,
                                    ],
                                    excludedWatchedChatIds: (
                                      props.config.excludedWatchedChatIds ?? []
                                    ).filter((id) => id !== chat.chatId),
                                  },
                                })
                              }
                            >
                              添加群聊 · {chat.name}
                            </Button>
                          ))}
                      </ScrollView>
                    </>
                  ) : null}
                  <View style={styles.followGrid}>
                    {watchedUsers.map((user) => (
                      <View key={`user:${user.id}`} style={styles.followTile}>
                        <Pressable
                          highlightStyle={styles.selected}
                          accessibilityRole="button"
                          accessibilityLabel={`关注用户 ${user.name}`}
                          onPress={() => setFollow({ senderId: user.id })}
                          style={styles.followTileBody}
                        >
                          <WorkbenchAvatar name={user.name} url={user.avatarUrl} size={40} />
                          <Text numberOfLines={1} style={styles.followTileLabel}>
                            {shortFollowLabel(user.name)}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`取消关注用户 ${user.name}`}
                          disabled={busy}
                          onPress={() =>
                            void act({
                              op: "configure",
                              accountId: props.accountId,
                              config: {
                                watchedUserIds: (props.config.watchedUserIds ?? []).filter(
                                  (id) => id !== user.id,
                                ),
                              },
                            })
                          }
                          style={styles.followCancel}
                        >
                          <ThemedX size={10} uniProps={navigationIconIdle} />
                        </Pressable>
                      </View>
                    ))}
                    {watchedBots.map((bot) => (
                      <View key={`bot:${bot.id}`} style={styles.followTile}>
                        <Pressable
                          highlightStyle={styles.selected}
                          accessibilityRole="button"
                          accessibilityLabel={`关注机器人 ${bot.name}`}
                          onPress={() => setFollow({ senderId: bot.id })}
                          style={styles.followTileBody}
                        >
                          <WorkbenchAvatar name={bot.name} url={bot.avatarUrl} size={40} />
                          <Text numberOfLines={1} style={styles.followTileLabel}>
                            {shortFollowLabel(bot.name)}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`取消关注机器人 ${bot.name}`}
                          disabled={busy}
                          onPress={() =>
                            void act({
                              op: "configure",
                              accountId: props.accountId,
                              config: {
                                watchedBotIds: (props.config.watchedBotIds ?? []).filter(
                                  (id) => id !== bot.id,
                                ),
                                watchedUserIds: (props.config.watchedUserIds ?? []).filter(
                                  (id) => id !== bot.id,
                                ),
                              },
                            })
                          }
                          style={styles.followCancel}
                        >
                          <ThemedX size={10} uniProps={navigationIconIdle} />
                        </Pressable>
                      </View>
                    ))}
                    {watchedGroups.map((chat) => (
                      <View key={`chat:${chat.chatId}`} style={styles.followTile}>
                        <Pressable
                          highlightStyle={styles.selected}
                          accessibilityRole="button"
                          accessibilityLabel={`关注群聊 ${chat.name}`}
                          onPress={() => setFollow({ chatId: chat.chatId })}
                          style={styles.followTileBody}
                        >
                          <WorkbenchAvatar name={chat.name} url={chat.avatarUrl} size={40} />
                          <Text numberOfLines={1} style={styles.followTileLabel}>
                            {shortFollowLabel(chat.name)}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`取消关注群聊 ${chat.name}`}
                          disabled={busy}
                          onPress={() =>
                            void act({
                              op: "configure",
                              accountId: props.accountId,
                              config: {
                                watchedChatIds: (props.config.watchedChatIds ?? []).filter(
                                  (id) => id !== chat.chatId,
                                ),
                                excludedWatchedChatIds: [
                                  ...new Set([
                                    ...(props.config.excludedWatchedChatIds ?? []),
                                    chat.chatId,
                                  ]),
                                ],
                              },
                            })
                          }
                          style={styles.followCancel}
                        >
                          <ThemedX size={10} uniProps={navigationIconIdle} />
                        </Pressable>
                      </View>
                    ))}
                  </View>
                  <Button
                    size="sm"
                    variant="ghost"
                    leftIcon={filtersOpen ? ChevronUp : SlidersHorizontal}
                    accessibilityLabel={filtersOpen ? "收起搜索与排序" : "展开搜索与排序"}
                    accessibilityState={{ expanded: filtersOpen }}
                    testID="workbench-toggle-filters"
                    onPress={() => setFiltersOpen((value) => !value)}
                  >
                    {filtersOpen ? "收起搜索与排序" : "搜索与排序"}
                  </Button>
                  {!filtersOpen ? (
                    <Text style={styles.muted} numberOfLines={1}>
                      {filterSummary({ search, filter, status, range, grouped })}
                    </Text>
                  ) : null}
                  {filtersOpen ? (
                    <View style={styles.controlsPanel} testID="workbench-filter-panel">
                      <FormTextInput
                        accessibilityLabel="搜索事项和消息"
                        placeholder="搜索事项、消息、用户、会话或会议"
                        maxLength={1000}
                        value={search}
                        onChangeText={setSearch}
                      />
                      {search ? (
                        <Button variant="ghost" onPress={() => setSearch("")}>
                          清除搜索
                        </Button>
                      ) : null}
                      <Text style={styles.muted}>
                        搜索当前账号全部已缓存记录，可读取会话历史补充范围。
                      </Text>
                      {filter === "history" ? (
                        <Text style={styles.muted}>已完成人工事项 · 可查看原文或恢复</Text>
                      ) : (
                        <View style={styles.row}>
                          {(["pending", "completed", "any"] as const).map((value, index) => (
                            <Button
                              key={value}
                              variant={value === status ? "secondary" : "ghost"}
                              onPress={() => setStatus(value)}
                            >
                              {["未完成", "已完成", "所有状态"][index]}
                            </Button>
                          ))}
                        </View>
                      )}
                      <View style={styles.row}>
                        {[0, 7, 30].map((days) => (
                          <Button
                            key={days}
                            variant={range === days ? "secondary" : "ghost"}
                            onPress={() => setRange(days)}
                          >
                            {days ? `最近 ${days} 天` : "全部时间"}
                          </Button>
                        ))}
                        <Button variant="ghost" onPress={() => setGrouped((value) => !value)}>
                          {grouped ? "按时间排列" : "按会话分组"}
                        </Button>
                      </View>
                      {matterMode ? (
                        <View style={styles.row}>
                          <Button
                            variant="ghost"
                            onPress={() =>
                              setCheckedMatters(mainMatters.map((matter) => matter.id))
                            }
                          >
                            选择当前已加载事项
                          </Button>
                          <Button
                            variant="ghost"
                            onPress={() => {
                              setChecked([]);
                              setCheckedMatters([]);
                            }}
                          >
                            清除选择
                          </Button>
                          <Text style={styles.muted}>已选 {selectedMatters.length} 个事项</Text>
                          <Button
                            variant="outline"
                            disabled={busy || !selectedMatters.length}
                            onPress={() =>
                              void act({
                                op: "complete_matter",
                                accountId: props.accountId,
                                matterIds: selectedMatters.map((matter) => matter.id),
                                completed: true,
                              })
                            }
                          >
                            完成所选事项
                          </Button>
                          <Button
                            variant="ghost"
                            disabled={busy || !selectedMatters.length}
                            onPress={() =>
                              void act({
                                op: "complete_matter",
                                accountId: props.accountId,
                                matterIds: selectedMatters.map((matter) => matter.id),
                                completed: false,
                              })
                            }
                          >
                            恢复所选事项
                          </Button>
                        </View>
                      ) : (
                        <View style={styles.row}>
                          <Button
                            variant="ghost"
                            onPress={() =>
                              setChecked(
                                mainMessages
                                  .filter((message) => message.categories.length > 0)
                                  .map((message) => message.id),
                              )
                            }
                          >
                            选择当前已加载消息
                          </Button>
                          <Button variant="ghost" onPress={() => setChecked([])}>
                            清除选择
                          </Button>
                          <Text style={styles.muted}>已选 {selectedMessages.length} 条事项</Text>
                          <Button
                            variant="outline"
                            disabled={busy || !selectedMessages.length}
                            onPress={() =>
                              void act({
                                op: "complete",
                                accountId: props.accountId,
                                messageIds: selectedMessages.map((message) => message.messageId),
                                completed: true,
                              })
                            }
                          >
                            完成所选事项
                          </Button>
                          <Button
                            variant="ghost"
                            disabled={busy || !selectedMessages.length}
                            onPress={() =>
                              void act({
                                op: "complete",
                                accountId: props.accountId,
                                messageIds: selectedMessages.map((message) => message.messageId),
                                completed: false,
                              })
                            }
                          >
                            恢复所选事项
                          </Button>
                        </View>
                      )}
                      <Button
                        variant="outline"
                        disabled={busy || props.busy}
                        onPress={() => void act({ op: "sync", accountId: props.accountId })}
                      >
                        同步消息
                      </Button>
                      <Text style={styles.muted}>
                        {props.sync
                          ? `${props.sync.state === "complete" ? "已读取当前区间" : "历史可能尚未加载完整"} · ${props.sync.updatedAt ?? "尚未同步"}`
                          : "当前为已缓存消息，历史尚未完整读取"}
                      </Text>
                      {props.sync?.error ? (
                        <Text style={styles.error}>{props.sync.error}</Text>
                      ) : null}
                    </View>
                  ) : null}
                </View>
                <ScrollView>
                  {matterMode && topMatters.length ? (
                    <View testID="workbench-followed-matters">
                      <Text style={[styles.title, styles.card]}>关注事项</Text>
                      {topMatters.map((matter) => (
                        <Pressable
                          key={matter.id}
                          highlightStyle={styles.selected}
                          accessibilityRole="button"
                          accessibilityLabel={`关注事项 ${matter.chatName ?? matter.chatId}`}
                          testID={`workbench-followed-matter-${matter.id}`}
                          onPress={() => void selectMatter(matter)}
                          style={styles.card}
                        >
                          <Text style={styles.muted}>
                            {matter.chatName ?? matter.chatId} · 关注 ·{" "}
                            {formatSystemDateTime(matter.lastMessageAt, {
                              month: "numeric",
                              day: "numeric",
                              hour: "numeric",
                              minute: "2-digit",
                            })}
                          </Text>
                          <Text numberOfLines={2} style={styles.text}>
                            {matter.preview}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  ) : null}
                  {!matterMode && topMessages.length ? (
                    <View testID="workbench-followed-messages">
                      <Text style={[styles.title, styles.card]}>关注消息</Text>
                      {topMessages.map((message) => (
                        <Pressable
                          key={message.id}
                          highlightStyle={styles.selected}
                          accessibilityRole="button"
                          accessibilityLabel={`关注消息 ${message.chatName ?? message.chatId}`}
                          testID={`workbench-followed-message-${message.id}`}
                          onPress={() => {
                            setSelectedMatterId(null);
                            setSelectedId(message.id);
                          }}
                          style={styles.card}
                        >
                          <Text style={styles.muted}>
                            {message.chatName ?? message.chatId} · {sender(message).name} · 关注 ·{" "}
                            {formatSystemDateTime(message.createTime, {
                              month: "numeric",
                              day: "numeric",
                              hour: "numeric",
                              minute: "2-digit",
                            })}
                          </Text>
                          <Text numberOfLines={2} style={styles.text}>
                            {message.deleted ? "消息已撤回" : message.content}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  ) : null}
                  {matterMode ? (
                    <>
                      {matterRows.map((matter, index) => {
                        const previewSenderId = matter.previewSenderId;
                        const previewSender = previewSenderId
                          ? profiles.get(previewSenderId)
                          : undefined;
                        const previewSenderName =
                          previewSender?.name || matter.previewSenderName || previewSenderId || "";
                        return (
                          <View key={matter.id}>
                            {grouped && matterRows[index - 1]?.chatId !== matter.chatId ? (
                              <Text style={[styles.title, styles.card]}>
                                {matter.chatName ?? matter.chatId}
                              </Text>
                            ) : null}
                            <Button
                              variant="ghost"
                              accessibilityLabel={`选择事项 ${matter.id}`}
                              onPress={() =>
                                setCheckedMatters((value) =>
                                  value.includes(matter.id)
                                    ? value.filter((id) => id !== matter.id)
                                    : [...value, matter.id],
                                )
                              }
                            >
                              {checkedMatters.includes(matter.id) ? "已选择" : "选择"}
                            </Button>
                            <View
                              style={[
                                styles.card,
                                selectedMatterId === matter.id && styles.selected,
                              ]}
                            >
                              {chatIdentity({
                                accountId: matter.accountId,
                                chatId: matter.chatId,
                                chatType: matter.chatType,
                                outbound: false,
                                senderId: matter.previewSenderId ?? matter.senderIds[0] ?? "",
                              })}
                              {matter.chatType === "group" && previewSenderId ? (
                                <WorkbenchIdentity
                                  name={previewSenderName}
                                  avatarUrl={previewSender?.avatarUrl}
                                  size={24}
                                  secondary
                                  onPress={() =>
                                    openProfile(
                                      previewSenderId,
                                      previewSenderName,
                                      previewSender?.avatarUrl,
                                    )
                                  }
                                />
                              ) : null}
                              <Pressable
                                highlightStyle={styles.selected}
                                accessibilityRole="button"
                                testID={`workbench-matter-${matter.id}`}
                                onPress={() => void selectMatter(matter)}
                                style={styles.messageBody}
                              >
                                <Text style={styles.muted}>
                                  {matter.chatName ?? matter.chatId} · {matter.messageCount} 条消息
                                  · {matter.subMatters.length} 个子事项 ·{" "}
                                  {formatSystemDateTime(matter.lastMessageAt, {
                                    month: "numeric",
                                    day: "numeric",
                                    hour: "numeric",
                                    minute: "2-digit",
                                    ...(new Date(matter.lastMessageAt).getFullYear() !==
                                    new Date().getFullYear()
                                      ? { year: "numeric" }
                                      : {}),
                                  })}
                                </Text>
                                <Text numberOfLines={3} style={styles.text}>
                                  {matter.preview}
                                </Text>
                                <Text style={styles.muted}>
                                  {matter.categories
                                    .map(
                                      (category) =>
                                        navigationItems.find((item) => item.id === category)?.label,
                                    )
                                    .join(" · ")}
                                  {matter.completed ? " · 已完成" : ""}
                                </Text>
                              </Pressable>
                            </View>
                          </View>
                        );
                      })}
                      {!mainMatters.length && !topMatters.length ? (
                        <Text style={[styles.muted, styles.content]}>当前范围没有事项</Text>
                      ) : null}
                      {props.hasMore ? (
                        <Button variant="ghost" disabled={props.busy} onPress={props.onLoadMore}>
                          加载更多事项
                        </Button>
                      ) : null}
                    </>
                  ) : (
                    <>
                      {rows.map((message, index) => (
                        <View key={message.id}>
                          {grouped && rows[index - 1]?.chatId !== message.chatId ? (
                            <Text style={[styles.title, styles.card]}>
                              {message.chatName ?? message.chatId}
                            </Text>
                          ) : null}
                          {message.categories.length > 0 ? (
                            <Button
                              variant="ghost"
                              accessibilityLabel={`选择事项 ${message.id}`}
                              onPress={() =>
                                setChecked((value) =>
                                  value.includes(message.id)
                                    ? value.filter((id) => id !== message.id)
                                    : [...value, message.id],
                                )
                              }
                            >
                              {checked.includes(message.id) ? "已选择" : "选择"}
                            </Button>
                          ) : null}
                          <View style={[styles.card, selectedId === message.id && styles.selected]}>
                            {chatIdentity(message)}
                            {message.chatType === "group" ? (
                              <WorkbenchIdentity
                                name={sender(message).name}
                                avatarUrl={sender(message).avatarUrl}
                                size={24}
                                secondary
                                onPress={() =>
                                  openProfile(
                                    message.senderId,
                                    sender(message).name,
                                    sender(message).avatarUrl,
                                  )
                                }
                              />
                            ) : null}
                            <Pressable
                              highlightStyle={styles.selected}
                              accessibilityRole="button"
                              testID={`workbench-message-${message.id}`}
                              onPress={() => {
                                setSelectedMatterId(null);
                                setSelectedId(message.id);
                              }}
                              style={styles.messageBody}
                            >
                              <Text style={styles.muted}>
                                {message.chatName ?? message.chatId} ·{" "}
                                {formatSystemDateTime(message.createTime, {
                                  month: "numeric",
                                  day: "numeric",
                                  hour: "numeric",
                                  minute: "2-digit",
                                  ...(new Date(message.createTime).getFullYear() !==
                                  new Date().getFullYear()
                                    ? { year: "numeric" }
                                    : {}),
                                })}
                              </Text>
                              <Text numberOfLines={3} style={styles.text}>
                                {message.deleted ? "消息已撤回" : message.content}
                              </Text>
                              <Text style={styles.muted}>
                                {message.categories
                                  .map(
                                    (category) =>
                                      navigationItems.find((item) => item.id === category)?.label,
                                  )
                                  .join(" · ")}
                                {message.completed ? " · 已完成" : ""}
                                {message.edited ? " · 已更新" : ""}
                              </Text>
                            </Pressable>
                          </View>
                        </View>
                      ))}
                      {!mainMessages.length && !topMessages.length ? (
                        <Text style={[styles.muted, styles.content]}>当前范围没有消息</Text>
                      ) : null}
                      {props.hasMore ? (
                        <Button variant="ghost" disabled={props.busy} onPress={props.onLoadMore}>
                          加载更多消息
                        </Button>
                      ) : null}
                    </>
                  )}
                </ScrollView>
              </>
            )}
          </View>
        ) : null}
        {!compact ? (
          <WorkbenchResizeHandle
            value={listWidth}
            min={240}
            max={Math.min(500, width - 680)}
            onChange={setListWidth}
            label="调整消息列表列宽"
          />
        ) : null}
        {!compact || selected ? <View style={styles.panel}>{detail}</View> : null}
      </View>
      {person ? (
        <WorkbenchProfileCard
          key={`${props.accountId}:${person.userId}`}
          accountId={props.accountId}
          {...person}
          request={props.request}
          onClose={() => setPerson(undefined)}
        />
      ) : null}
    </View>
  );
}

function summaryStatusLabel(status: LarkWorkbenchMatter["summaryStatus"]) {
  if (status === "updating") return "总结更新中";
  if (status === "ready") return "总结已更新";
  if (status === "error") return "总结更新失败";
  if (status === "unconfigured") return "未配置总结模型";
  return "等待更新总结";
}
function summaryPlaceholder(matter: LarkWorkbenchMatter) {
  if (matter.summaryStatus === "updating") return "正在根据最新消息更新事项总结和子事项。";
  if (matter.summaryStatus === "unconfigured")
    return "请先在飞书工作台设置中配置默认 Project 与模型，然后点击“更新总结”。";
  if (matter.summaryStatus === "error") return "总结生成失败，可点击“更新总结”重试。";
  return "尚未生成事项总结，可点击“更新总结”。";
}
// oxlint-disable-next-line complexity -- Presentation includes summary, sub-matters, source history and inherited reply state.
function SourcePanel(
  props: InboxProps & {
    selected: LarkWorkbenchMessage;
    matter?: LarkWorkbenchMatter;
    matterMessages?: LarkWorkbenchMessage[];
    panelFlex: number;
    onContext: (messages: LarkWorkbenchMessage[]) => void;
    onProfile: (userId: string, name: string, avatarUrl?: string) => void;
    onSelectSource?: (messageId: string) => void;
  },
) {
  const styles = useWorkbenchStyles();
  const { selected, request, accountId, onContext, matter } = props;
  const key = draftKey(props.serverId, props.accountId, selected.chatId, selected.threadId, "lark");
  const text = useWorkbenchLocalState((state) => state.drafts[key] ?? "");
  const pending = useWorkbenchLocalState((state) => state.requests[key]);
  const localReady = useWorkbenchLocalReady();
  const setDraft = useWorkbenchLocalState((state) => state.setDraft);
  const [context, setContext] = useState<LarkWorkbenchMessage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasOlder, setHasOlder] = useState(false);
  const [history, setHistory] = useState<LarkWorkbenchSyncStatus | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const locatedRef = useRef(false);
  const loadingOlderRef = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    locatedRef.current = false;
    loadingOlderRef.current = false;
    setContext([]);
    setHasOlder(false);
    setHistory(null);
    setError(null);
    if (matter) return;
    const load = async () => {
      let cursor: string | undefined;
      let accumulated: LarkWorkbenchMessage[] = [];
      for (let page = 0; page < 60; page++) {
        if (!current) return;
        const result = await request({
          op: "messages",
          accountId,
          filter: "messages",
          chatId: selected.chatId,
          limit: 200,
          cursor,
        });
        if (!current) return;
        if (result.error) throw new Error(result.error);
        const batch = result.messages ?? [];
        accumulated = mergeWorkbenchMessages(accumulated, batch);
        setContext(accumulated);
        onContext(batch);
        const found = accumulated.some(
          (message) => message.messageId === selected.messageId || message.id === selected.id,
        );
        const canOlder = Boolean(result.hasMore && result.cursor && batch.length);
        if (found || !canOlder) {
          setHasOlder(canOlder);
          break;
        }
        cursor = result.cursor ?? undefined;
      }
    };
    void load().catch((reason) => {
      if (current) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      current = false;
    };
  }, [request, accountId, selected.chatId, selected.messageId, selected.id, onContext, matter]);
  const displayed = Array.from(
    new Map(
      [
        ...props.messages.filter(
          (message) => message.accountId === accountId && message.chatId === selected.chatId,
        ),
        ...context,
        selected,
      ].map((message) => [
        message.id,
        props.messages.find((item) => item.id === message.id) ?? message,
      ]),
    ).values(),
  ).sort((a, b) => a.createTime - b.createTime || a.id.localeCompare(b.id));
  async function send() {
    setBusy(true);
    setError(null);
    const transaction = useWorkbenchLocalState.getState().beginSend(key, text.trim());
    try {
      const result = await props.request({
        op: "send",
        accountId: props.accountId,
        chatId: selected.chatId,
        threadId: selected.threadId,
        text: transaction.text,
        clientRequestId: transaction.id,
      });
      if (result.error) throw new Error(result.error);
      const state = result.receipt?.state;
      useWorkbenchLocalState
        .getState()
        .settleSend(
          key,
          transaction.id,
          state === "sent" || state === "failed" ? state : "unknown",
        );
      if (!alive.current) return;
      if (state === "sent") props.onRefresh();
      else setError(result.receipt?.error ?? "发送结果尚未确认，请核对结果");
    } catch (reason) {
      useWorkbenchLocalState.getState().settleSend(key, transaction.id, "unknown");
      if (alive.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function loadOlder() {
    if (loadingOlderRef.current || busy) return;
    const oldest = displayed[0];
    if (!oldest) return;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const result = await request({
        op: "messages",
        accountId,
        filter: "messages",
        chatId: selected.chatId,
        limit: 200,
        cursor: oldest.id,
      });
      if (!alive.current) return;
      if (result.error) throw new Error(result.error);
      const batch = result.messages ?? [];
      setContext((old) => mergeWorkbenchMessages(old, batch));
      props.onContext(batch);
      setHasOlder(Boolean(result.hasMore && result.cursor && batch.length));
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      loadingOlderRef.current = false;
      if (alive.current) setLoadingOlder(false);
    }
  }
  function handleScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    if (event.nativeEvent.contentOffset.y <= 80 && hasOlder) void loadOlder();
  }
  async function refreshSummary() {
    if (!matter) return;
    setBusy(true);
    setError(null);
    try {
      const response = await props.request({
        op: "refresh_matter",
        accountId: props.accountId,
        matterId: matter.id,
      });
      if (response.error) throw new Error(response.error);
      if (alive.current) props.onRefresh();
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function loadHistory() {
    setBusy(true);
    setError(null);
    try {
      const response = await request({
        op: "sync",
        accountId,
        chatId: selected.chatId,
        cursor: history?.cursor ?? undefined,
        limit: 100,
      });
      if (!alive.current) return;
      if (response.error) throw new Error(response.error);
      setHistory(response.sync ?? null);
      setContext((old) => mergeWorkbenchMessages(old, response.messages ?? []));
      props.onContext(response.messages ?? []);
      if (response.messages?.length) setHasOlder(true);
      props.onRefresh();
    } catch (reason) {
      if (alive.current) setError(String(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  let historyLabel = "读取此会话历史";
  if (history)
    historyLabel = history.state === "complete" ? "已读取可访问历史" : "继续读取更早历史";
  const displayedMessages = matter ? (props.matterMessages ?? [selected]) : displayed;
  return (
    <View style={[styles.panel, { flex: props.panelFlex }]}>
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.content}
        onScroll={handleScroll}
        scrollEventThrottle={100}
        testID="workbench-source-scroll"
      >
        {matter ? (
          <>
            <Text style={styles.title}>事项总结</Text>
            <Text style={styles.muted}>
              {summaryStatusLabel(matter.summaryStatus)}
              {matter.summaryUpdatedAt
                ? ` · ${formatSystemDateTime(Date.parse(matter.summaryUpdatedAt) || 0)}`
                : ""}
            </Text>
            <Button
              variant="outline"
              disabled={busy || matter.summaryStatus === "updating"}
              onPress={() => void refreshSummary()}
            >
              {matter.summaryStatus === "updating" ? "总结更新中" : "更新总结"}
            </Button>
            {matter.summaryError ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {matter.summaryError}
              </Text>
            ) : null}
            <Text selectable style={styles.text}>
              {matter.summary || summaryPlaceholder(matter)}
            </Text>
            <Text style={styles.title}>子事项 · {matter.subMatters.length}</Text>
            {matter.subMatters.length ? (
              matter.subMatters.map((subMatter) => (
                <View
                  key={subMatter.id}
                  style={styles.card}
                  testID={`workbench-submatter-${subMatter.id}`}
                >
                  <Text style={styles.title}>
                    {subMatter.title} · {subMatter.status === "done" ? "已完成" : "未完成"}
                  </Text>
                  {subMatter.summary ? (
                    <Text selectable style={styles.text}>
                      {subMatter.summary}
                    </Text>
                  ) : null}
                  {subMatter.messageIds.length ? (
                    <View style={styles.row}>
                      {subMatter.messageIds.slice(0, 5).map((messageId, index) => (
                        <Button
                          key={messageId}
                          variant="ghost"
                          onPress={() => props.onSelectSource?.(messageId)}
                        >
                          查看消息 {index + 1}
                        </Button>
                      ))}
                    </View>
                  ) : null}
                </View>
              ))
            ) : (
              <Text style={styles.muted}>尚无子事项，更新总结后由 AI 从对话中拆分。</Text>
            )}
          </>
        ) : null}
        <Text style={styles.title}>{matter ? "事项关联消息" : "原始飞书消息"}</Text>
        {matter ? (
          <Text style={styles.muted}>
            本事项由 {matter.messageCount} 条消息组成，已与事项一同保存在本机。
          </Text>
        ) : (
          <>
            <Button
              variant="ghost"
              disabled={busy || history?.state === "complete"}
              onPress={() => void loadHistory()}
            >
              {historyLabel}
            </Button>
            <Text style={styles.muted}>
              当前展示该会话全部已加载消息
              {history
                ? ` · ${history.state === "complete" ? "历史读取完成" : "历史尚未完整读取"}`
                : ""}
              。上下滚动查看全部消息，定位到当前事项；历史浏览不会触发替身任务。
            </Text>
            {hasOlder ? (
              <Button
                variant="ghost"
                disabled={loadingOlder || busy}
                onPress={() => void loadOlder()}
              >
                {loadingOlder ? "正在加载更早消息" : "加载更早消息"}
              </Button>
            ) : null}
          </>
        )}
        {displayedMessages.map((message) => (
          <View
            style={[styles.card, message.id === selected.id && styles.selected]}
            key={message.id}
            testID={`workbench-source-${message.id}`}
            onLayout={
              message.id === selected.id
                ? (event) => {
                    if (locatedRef.current) return;
                    locatedRef.current = true;
                    scrollRef.current?.scrollTo({
                      y: Math.max(0, event.nativeEvent.layout.y - 24),
                      animated: false,
                    });
                  }
                : undefined
            }
          >
            <WorkbenchIdentity
              name={
                props.profiles?.find(
                  (profile) =>
                    profile.accountId === accountId && profile.userId === message.senderId,
                )?.name ||
                message.senderName ||
                message.senderId
              }
              avatarUrl={
                props.profiles?.find(
                  (profile) =>
                    profile.accountId === accountId && profile.userId === message.senderId,
                )?.avatarUrl || message.senderAvatarUrl
              }
              secondary
              size={32}
              onPress={() =>
                props.onProfile(
                  message.senderId,
                  message.senderName || message.senderId,
                  message.senderAvatarUrl,
                )
              }
            />
            <Text style={styles.muted}>{formatSystemDateTime(message.createTime)}</Text>
            <Text selectable style={styles.text}>
              {message.deleted ? "消息已撤回" : message.content}
            </Text>
            {message.edited ? <Text style={styles.muted}>消息已更新，总结需刷新</Text> : null}
          </View>
        ))}
        <View style={styles.row}>
          <Button
            variant="ghost"
            onPress={() =>
              void props
                .request({
                  op: "configure",
                  accountId: props.accountId,
                  config: {
                    watchedUserIds: [
                      ...new Set([...(props.config.watchedUserIds ?? []), selected.senderId]),
                    ],
                  },
                })
                .then(props.onRefresh)
                .catch((reason) => setError(String(reason)))
            }
          >
            关注此用户
          </Button>
          {selected.chatType === "group" ? (
            <Button
              variant="ghost"
              onPress={() =>
                void props
                  .request({
                    op: "configure",
                    accountId: props.accountId,
                    config: {
                      watchedChatIds: [
                        ...new Set([...(props.config.watchedChatIds ?? []), selected.chatId]),
                      ],
                      excludedWatchedChatIds: (props.config.excludedWatchedChatIds ?? []).filter(
                        (id) => id !== selected.chatId,
                      ),
                    },
                  })
                  .then(props.onRefresh)
                  .catch((reason) => setError(String(reason)))
              }
            >
              关注此群聊
            </Button>
          ) : null}
        </View>
      </ScrollView>
      <View style={styles.editor}>
        <Text style={styles.muted}>
          以 {props.accountId} 发送到 {selected.chatName ?? selected.chatId}
          {selected.threadId ? " · 原话题" : ""}
        </Text>
        <FormTextInput
          multiline
          accessibilityLabel="飞书消息"
          placeholder="发送飞书消息"
          value={text}
          editable={localReady && !pending && !busy}
          onChangeText={(value) => setDraft(key, value)}
        />
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
        <Button
          disabled={
            !localReady || (!text.trim() && !pending) || busy || (!pending && selected.deleted)
          }
          onPress={() => void send()}
        >
          {pending ? "核对发送结果" : "发送飞书消息"}
        </Button>
      </View>
    </View>
  );
}

// oxlint-disable-next-line complexity -- Presentation includes inherited routing, source coverage and result states.
function AiPanel(
  props: InboxProps & {
    selected: LarkWorkbenchMessage;
    panelFlex: number;
    onSelectSource: (id: string) => void;
  },
) {
  const styles = useWorkbenchStyles();
  const { selected } = props;
  const key = draftKey(props.serverId, props.accountId, selected.chatId, selected.threadId, "ai");
  const prompt = useWorkbenchLocalState((state) => state.drafts[key] ?? "");
  const setDraft = useWorkbenchLocalState((state) => state.setDraft);
  const result = useWorkbenchLocalState((state) => state.ai[key]);
  const sourceVersion = result?.sourceVersion;
  const setResult = useWorkbenchLocalState((state) => state.setAi);
  const version = JSON.stringify(
    props.messages
      .filter(
        (message) => message.chatId === selected.chatId && message.threadId === selected.threadId,
      )
      .map((message) => [message.id, message.content, message.deleted]),
  );
  const [error, setError] = useState<string | null>(null);
  const busy = useWorkbenchLocalState((state) => state.aiPending[key] ?? false);
  const setPending = useWorkbenchLocalState((state) => state.setAiPending);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const settings = props.conversations.find((chat) => chat.chatId === selected.chatId)?.settings;
  const projectId = settings?.projectId ?? props.config.defaultProjectId;
  async function ai(kind: "summary" | "reply") {
    setPending(key, true);
    setError(null);
    try {
      const response = await props.request({
        op: "ai",
        accountId: props.accountId,
        chatId: selected.chatId,
        threadId: selected.threadId,
        kind,
        prompt: prompt.trim() || undefined,
      });
      if (response.error) throw new Error(response.error);
      if (useWorkbenchLocalState.getState().drafts[key] === prompt) setDraft(key, "");
      setResult(key, {
        agentId: response.agentId,
        summary: response.summary,
        sourceScope: response.sourceScope,
        sourceVersion: version,
      });
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPending(key, false);
    }
  }
  return (
    <View style={[styles.panel, { flex: props.panelFlex }]}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>消息总结 / AI 对话</Text>
        {sourceVersion && sourceVersion !== version ? (
          <Text style={styles.muted}>来源已有新消息或内容更新，请刷新总结。</Text>
        ) : null}
        <Text style={styles.muted}>
          Project：{projectId ?? "尚未配置"}（{settings?.projectId ? "会话专属" : "账号默认"}）
        </Text>
        <Text style={styles.muted}>
          模型：{settings?.model ?? props.config.defaultModel ?? "Project 默认"}
        </Text>
        <Button variant="outline" disabled={busy || !projectId} onPress={() => void ai("summary")}>
          总结当前话题
        </Button>
        <Text selectable style={styles.text}>
          {result?.summary ??
            (result?.agentId
              ? "指令已交给 AI，可打开会话查看实时输出。"
              : "按需总结当前会话或话题，提取关键事实和待办。")}
        </Text>
        {result?.sourceScope ? (
          <Text style={styles.muted}>
            来源：{result.sourceScope.messageIds.length} 条消息 · {result.sourceScope.chatId}
          </Text>
        ) : null}
        {result?.sourceScope?.messageIds.map((id) => {
          const source = props.messages.find((message) => message.messageId === id);
          return (
            <Button key={id} variant="ghost" onPress={() => props.onSelectSource(id)}>
              {source
                ? `${source.senderName ?? source.senderId}：${source.content.slice(0, 60)}`
                : `查看源消息 ${id}`}
            </Button>
          );
        })}
        {result?.agentId ? (
          <Button variant="ghost" onPress={() => props.onOpenAgent(result.agentId!)}>
            打开 AI 会话
          </Button>
        ) : null}
        {result?.agentId ? props.renderAgentOutput?.(result.agentId) : null}
      </ScrollView>
      <View style={styles.editor}>
        <FormTextInput
          multiline
          accessibilityLabel="AI 指令"
          placeholder="让 AI 分析、起草或执行 Project 任务"
          value={prompt}
          onChangeText={(value) => setDraft(key, value)}
        />
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
        {!projectId ? <Text style={styles.muted}>请先配置账号默认或会话专属 Project。</Text> : null}
        <Button disabled={!prompt.trim() || busy || !projectId} onPress={() => void ai("reply")}>
          发送 AI 指令
        </Button>
      </View>
    </View>
  );
}
