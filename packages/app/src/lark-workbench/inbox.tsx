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
  ArrowLeft,
  AtSign,
  Bot,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Contact,
  Copy,
  History,
  ImagePlus,
  Inbox,
  LayoutGrid,
  MessageCircle,
  MessagesSquare,
  RefreshCw,
  Send,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  UserMinus,
  UserPlus,
  UserRound,
  Users,
  X,
} from "lucide-react-native";
import { withUnistyles } from "react-native-unistyles";
import type {
  LarkWorkbenchAction,
  LarkWorkbenchAssistantBrief,
  LarkWorkbenchAssistantDigest,
  LarkWorkbenchAssistantStatus,
  LarkWorkbenchConfig,
  LarkWorkbenchContact,
  LarkWorkbenchConversation,
  LarkWorkbenchCounts,
  LarkWorkbenchFilter,
  LarkWorkbenchMatter,
  LarkWorkbenchMeetingItem,
  LarkWorkbenchMessage,
  LarkWorkbenchProfile,
  LarkWorkbenchResponse,
  LarkWorkbenchSyncStatus,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import { effectiveWorkbenchRouting } from "@getpaseo/protocol/channel/lark/workbench-routing";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight as Pressable } from "@/components/ui/press-highlight";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { Theme } from "@/styles/theme";
import { formatSystemDateTime } from "@/utils/system-clock";
import { openExternalUrl } from "@/utils/open-external-url";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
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
import { WorkbenchAssistant } from "./assistant";
import { WorkbenchMessageContent } from "./workbench-message-content";
import { MatterRoutingEditor } from "./settings";
import { pickedImageToSendImage } from "./workbench-media";
import { useImageAttachmentPicker } from "@/hooks/use-image-attachment-picker";
import type { PickedImageAttachmentInput } from "@/hooks/image-attachment-picker";

const navigationIconActive = (theme: Theme) => ({ color: theme.colors.accent });
const navigationIconIdle = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const NAVIGATION_ICONS = {
  all: withUnistyles(Inbox),
  assistant: withUnistyles(Sparkles),
  board: withUnistyles(ClipboardList),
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

function viewHintText(filter: WorkbenchView): string | null {
  if (filter === "history") return "已完成人工事项 · 可查看原文或恢复";
  if (filter === "board") return "仅展示 AI 已总结事项 · 可完成或委派 AI 处理";
  if (filter === "meeting") return "会议按即将开始与已完成分组展示";
  if (filter === "assistant") return "个人只读助理 · 整理消息与补充上下文";
  return null;
}

function aiResultText(
  result: { summary?: string; agentId?: string } | undefined,
  continuedHandoff: boolean,
): string {
  if (result?.summary) return result.summary;
  if (result?.agentId)
    return continuedHandoff
      ? "已继续在事项 AI 处理会话中运行，可在下方查看会话输出。"
      : "指令已交给 AI，可打开会话查看实时输出。";
  return "通过下方 AI 指令继续对话、分析或起草，结果会保存在本机。";
}

function handoffStatusText(handoff: {
  sendMode: "review" | "auto";
  status?: "running" | "ready" | "error";
  error?: string | null;
  receipt?: { state?: string; error?: string | null };
}): string {
  if (handoff.status === "running") return "AI 处理中，可打开会话查看实时进度";
  if (handoff.status === "error") return handoff.error ?? "AI 处理失败，请重新委派";
  if (handoff.receipt?.state === "sent") return "AI 处理结果已发送给用户";
  if (handoff.sendMode === "review") return "AI 处理结果待审核";
  return handoff.receipt?.error ?? "AI 已处理，等待发送结果";
}

function assistantBriefText(brief: LarkWorkbenchAssistantBrief): string {
  if (brief.status === "used") return `助理补充上下文：${brief.summary ?? brief.notes ?? "已使用"}`;
  if (brief.status === "error")
    return `助理补充上下文失败（已直接执行）：${brief.error ?? "未知错误"}`;
  return "助理未补充上下文";
}

function routingSourceLabel(source: "matter" | "conversation" | "account" | null): string {
  if (source === "matter") return "事项专属";
  if (source === "conversation") return "会话专属";
  if (source === "account") return "账号默认";
  return "未配置";
}

function routingModelLabel(routing: {
  model?: string | null;
  modelScenarioId?: string | null;
}): string {
  return routing.model ?? routing.modelScenarioId ?? "Project 默认";
}

function navigationCount(id: WorkbenchView, counts?: LarkWorkbenchCounts) {
  if (!counts) return undefined;
  if (id === "history") return counts.completed;
  if (id === "board") return counts.summarized;
  if (id === "contacts" || id === "assistant") return undefined;
  return counts[id as LarkWorkbenchFilter];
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
  else if (input.filter === "board") parts.push("AI 已总结");
  else if (input.filter === "meeting") parts.push("即将开始与已完成");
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
  compact = false,
  onPress,
}: {
  id: WorkbenchView;
  label: string;
  active: boolean;
  count?: number;
  compact?: boolean;
  onPress: () => void;
}) {
  const styles = useWorkbenchStyles();
  const Icon = NAVIGATION_ICONS[id] ?? NAVIGATION_ICONS.all;
  let countBadge: ReactNode = null;
  if (count !== undefined) {
    countBadge = compact ? (
      <Text style={[styles.navigationCountCompact, active && styles.navigationCountActive]}>
        {count}
      </Text>
    ) : (
      <View style={[styles.navigationBadge, active && styles.navigationBadgeActive]}>
        <Text style={[styles.navigationCount, active && styles.navigationCountActive]}>
          {count}
        </Text>
      </View>
    );
  }
  return (
    <Pressable
      highlightStyle={compact ? styles.navigationItemCompactActive : styles.navigationItemHover}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      testID={`workbench-nav-${id}`}
      onPress={onPress}
      style={[
        compact ? styles.navigationItemCompact : styles.navigationItem,
        active && (compact ? styles.navigationItemCompactActive : styles.navigationItemActive),
      ]}
    >
      <Icon
        size={compact ? 15 : 20}
        uniProps={active ? navigationIconActive : navigationIconIdle}
      />
      <Text
        numberOfLines={compact ? 1 : 2}
        style={[
          styles.navigationLabel,
          compact && styles.navigationLabelCompact,
          active && styles.navigationLabelActive,
        ]}
      >
        {label}
      </Text>
      {countBadge}
    </Pressable>
  );
}

export type WorkbenchRequest = (action: LarkWorkbenchAction) => Promise<LarkWorkbenchResponse>;
interface InboxProps {
  serverId: string;
  accountId: string;
  config: LarkWorkbenchConfig;
  modes?: readonly { id: string; name: string }[];
  messages: LarkWorkbenchMessage[];
  followedMessages?: LarkWorkbenchMessage[];
  matters?: LarkWorkbenchMatter[];
  followedMatters?: LarkWorkbenchMatter[];
  meetings?: LarkWorkbenchMeetingItem[];
  contacts?: LarkWorkbenchContact[];
  conversations: LarkWorkbenchConversation[];
  profiles?: LarkWorkbenchProfile[];
  counts?: LarkWorkbenchCounts;
  sync?: LarkWorkbenchSyncStatus;
  tasks?: LarkWorkbenchResponse["tasks"];
  assistantStatus?: LarkWorkbenchAssistantStatus;
  assistantDigest?: LarkWorkbenchAssistantDigest;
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
  const [handoffMode, setHandoffMode] = useState<"review" | "auto">("review");
  const [handoffBusy, setHandoffBusy] = useState<string | null>(null);
  const [substitutePicker, setSubstitutePicker] = useState(false);
  const onQueryChange = props.onQueryChange;
  useEffect(() => {
    if (filter === "contacts" || filter === "assistant") return;
    let completed: boolean | undefined;
    let summarized: boolean | undefined;
    if (filter === "history") completed = true;
    else if (filter === "board") {
      completed = false;
      summarized = true;
    } else if (
      filter !== "messages" &&
      filter !== "bot_private" &&
      filter !== "meeting" &&
      status !== "any"
    )
      completed = status === "completed";
    const queryFilter: LarkWorkbenchFilter =
      filter === "history" || filter === "board" ? "all" : filter;
    onQueryChange?.({
      filter: queryFilter,
      completed,
      search: search.trim() || undefined,
      ...(summarized ? { summarized: true } : {}),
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
  const [aiInstruction, setAiInstruction] = useState("");
  const [checkedSubMatters, setCheckedSubMatters] = useState<string[]>([]);
  const [copiedChatName, setCopiedChatName] = useState(false);
  const meetingView = filter === "meeting" && props.meetings !== undefined;
  const boardMode = filter === "board";
  const matterMode =
    !meetingView &&
    props.matters !== undefined &&
    filter !== "messages" &&
    filter !== "bot_private";
  const [range, setRange] = useState(0);
  const [grouped, setGrouped] = useState(false);
  const [addFollow, setAddFollow] = useState(false);
  useEffect(() => {
    setDetailExpanded(false);
    setSubstitutePicker(false);
    setCheckedSubMatters([]);
    setCopiedChatName(false);
  }, [selectedId, selectedMatterId]);
  useEffect(() => {
    if (!copiedChatName) return;
    const timer = setTimeout(() => setCopiedChatName(false), 1500);
    return () => clearTimeout(timer);
  }, [copiedChatName]);
  const [sources, setSources] = useState<LarkWorkbenchMessage[]>([]);
  const handoffs = useWorkbenchLocalState((state) => state.handoffs);
  const setHandoffState = useWorkbenchLocalState((state) => state.setHandoff);
  const { request: pollRequest, accountId: pollAccountId, onRefresh: refreshInbox } = props;
  const runningHandoffKey = Array.from(
    new Set(
      Object.values(handoffs)
        .filter((handoff) => handoff.status === "running")
        .map((handoff) => handoff.matterId),
    ),
  )
    .sort()
    .join("|");
  useEffect(() => {
    if (!runningHandoffKey) return;
    const matterIds = runningHandoffKey.split("|");
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    // oxlint-disable-next-line complexity -- Polling merges background handoff state with local drafts, receipts and retry guards.
    const poll = async () => {
      let refreshed = false;
      for (const matterId of matterIds) {
        const current = useWorkbenchLocalState.getState().handoffs[matterId];
        if (!current || current.status !== "running") continue;
        try {
          const response = await pollRequest({
            op: "handoff",
            accountId: pollAccountId,
            matterId,
          });
          if (stopped) return;
          failures = 0;
          const next = response.handoff;
          if (!next) continue;
          const nextStatus = next.status ?? (next.text.trim() ? "ready" : "running");
          const agentId = next.agentId ?? response.agentId ?? current.agentId;
          const receipt = response.receipt ?? current.receipt;
          if (
            current.status === nextStatus &&
            current.text === next.text &&
            current.agentId === agentId &&
            current.receipt?.state === receipt?.state &&
            current.receipt?.messageId === receipt?.messageId &&
            current.receipt?.error === receipt?.error &&
            current.error === next.error &&
            current.assistantBrief?.status === next.assistantBrief?.status &&
            current.assistantBrief?.summary === next.assistantBrief?.summary &&
            current.assistantBrief?.error === next.assistantBrief?.error
          )
            continue;
          setHandoffState(matterId, {
            ...next,
            agentId,
            status: nextStatus,
            receipt,
          });
          if (nextStatus !== "running") refreshed = true;
        } catch (reason) {
          if (stopped) return;
          failures += 1;
          if (failures >= 3) {
            setHandoffState(matterId, {
              ...current,
              status: "error",
              error: reason instanceof Error ? reason.message : String(reason),
            });
            refreshed = true;
          }
        }
      }
      if (stopped) return;
      if (refreshed) refreshInbox();
      timer = setTimeout(() => void poll(), 1000);
    };
    timer = setTimeout(() => void poll(), 800);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [pollAccountId, pollRequest, refreshInbox, runningHandoffKey, setHandoffState]);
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
  // oxlint-disable-next-line complexity -- Resolves chat, counterparty and private-chat fallback in one identity.
  function chatDisplay(input: {
    chatId: string;
    chatType: "private" | "group";
    chatName?: string;
    senderId?: string;
    senderName?: string;
    senderAvatarUrl?: string;
    outbound?: boolean;
    previewSenderId?: string;
    previewSenderName?: string;
  }) {
    const chat = props.conversations.find(
      (entry) => entry.accountId === props.accountId && entry.chatId === input.chatId,
    );
    const usableName = (value?: string) => {
      const text = value?.trim();
      if (!text || text === input.chatId) return undefined;
      if (input.chatType === "private" && /^\d+$/u.test(text)) return undefined;
      return text;
    };
    const counterpartId =
      chat?.counterpartId ||
      (input.chatType === "private" && !input.outbound ? input.senderId : undefined);
    const counterpart = counterpartId ? profiles.get(counterpartId) : undefined;
    if (input.chatType === "private") {
      const inboundSender =
        !input.outbound && input.senderId && (!counterpartId || input.senderId === counterpartId)
          ? input
          : undefined;
      const previewSender =
        input.previewSenderId && (!counterpartId || input.previewSenderId === counterpartId)
          ? input
          : undefined;
      return {
        name:
          usableName(counterpart?.name) ||
          usableName(chat?.name) ||
          usableName(inboundSender?.senderName) ||
          usableName(previewSender?.previewSenderName) ||
          usableName(input.chatName) ||
          chat?.name ||
          input.chatName ||
          input.chatId,
        avatarUrl:
          counterpart?.avatarUrl ||
          chat?.avatarUrl ||
          (inboundSender ? input.senderAvatarUrl : undefined),
        counterpartId,
      };
    }
    return {
      name:
        usableName(chat?.name) ||
        usableName(input.chatName) ||
        chat?.name ||
        input.chatName ||
        input.chatId,
      avatarUrl: chat?.avatarUrl,
      counterpartId,
    };
  }
  function messageChatDisplay(
    message: Pick<
      LarkWorkbenchMessage,
      | "chatId"
      | "chatType"
      | "chatName"
      | "senderId"
      | "senderName"
      | "senderAvatarUrl"
      | "outbound"
    >,
  ) {
    return chatDisplay({
      chatId: message.chatId,
      chatType: message.chatType,
      chatName: message.chatName,
      senderId: message.senderId,
      senderName: message.senderName,
      senderAvatarUrl: message.senderAvatarUrl,
      outbound: message.outbound,
    });
  }
  function matterChatDisplay(
    matter: Pick<
      LarkWorkbenchMatter,
      "chatId" | "chatType" | "chatName" | "previewSenderId" | "previewSenderName"
    >,
  ) {
    return chatDisplay({
      chatId: matter.chatId,
      chatType: matter.chatType,
      chatName: matter.chatName,
      previewSenderId: matter.previewSenderId,
      previewSenderName: matter.previewSenderName,
    });
  }
  function chatIdentity(
    message: Pick<
      LarkWorkbenchMessage,
      | "accountId"
      | "chatId"
      | "chatType"
      | "outbound"
      | "senderId"
      | "senderName"
      | "chatName"
      | "senderAvatarUrl"
    >,
    interactive = true,
  ) {
    const display = messageChatDisplay(message);
    return (
      <WorkbenchIdentity
        name={display.name}
        avatarUrl={display.avatarUrl}
        size={34}
        shape={message.chatType === "private" ? "circle" : "rounded"}
        onPress={
          interactive && message.chatType === "private" && display.counterpartId
            ? () => openProfile(display.counterpartId!, display.name, display.avatarUrl)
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
  const selectedSubMatterIds = selectedMatter
    ? checkedSubMatters.filter((id) => selectedMatter.subMatters.some((sub) => sub.id === id))
    : [];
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
    if (filter === "contacts" || filter === "assistant") return false;
    if (filter === "bot_private")
      return !message.outbound && message.chatType === "private" && message.senderType === "bot";
    if (filter === "messages") return true;
    if (filter === "history") return message.completed && message.categories.length > 0;
    if (filter === "board") return !message.completed && message.categories.length > 0;
    if (!(filter === "all" ? message.categories.length > 0 : message.categories.includes(filter)))
      return false;
    return status === "any" || message.completed === (status === "completed");
  });
  const visibleMatters = filterWorkbenchMatters(matterList, {
    accountId: props.accountId,
    ...follow,
  }).filter((matter) => {
    if (cutoff && matter.lastMessageAt < cutoff) return false;
    if (filter === "contacts" || filter === "assistant") return false;
    if (filter === "board")
      return !matter.completed && matter.categories.length > 0 && matter.summary.trim().length > 0;
    if (filter === "history") return matter.completed && matter.categories.length > 0;
    if (filter === "all") return matter.categories.length > 0;
    if (filter === "messages" || filter === "bot_private") return false;
    if (!matter.categories.includes(filter)) return false;
    return status === "any" || matter.completed === (status === "completed");
  });
  const topGroupVisible =
    filter !== "contacts" &&
    filter !== "assistant" &&
    filter !== "meeting" &&
    !boardMode &&
    !follow.chatId &&
    !follow.senderId &&
    !search.trim();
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
  const meetingSearch = search.trim().toLocaleLowerCase();
  const visibleMeetings = (props.meetings ?? []).filter(
    (meeting) =>
      meeting.accountId === props.accountId &&
      (!range || meeting.lastMessageAt >= Date.now() - range * 86400000) &&
      (!meetingSearch ||
        [
          meeting.title,
          meeting.chatName,
          meeting.summary,
          ...meeting.subMatters.flatMap((subMatter) => [subMatter.title, subMatter.summary]),
        ].some((text) => text?.toLocaleLowerCase().includes(meetingSearch))),
  );
  const upcomingMeetings = visibleMeetings.filter((meeting) => meeting.status !== "completed");
  const completedMeetings = visibleMeetings.filter((meeting) => meeting.status === "completed");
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
  const contactCandidates = (() => {
    const candidates = new Map<string, LarkWorkbenchContact>();
    const addCandidate = (contact: LarkWorkbenchContact) => {
      candidates.set(`${contact.kind}:${contact.id}`, contact);
    };
    for (const chat of props.conversations) {
      if (chat.accountId !== props.accountId || chat.chatType !== "group") continue;
      addCandidate({
        accountId: props.accountId,
        kind: "group",
        id: chat.chatId,
        name: chat.name?.trim() || chat.chatId,
        avatarUrl: chat.avatarUrl,
        chatId: chat.chatId,
        followed: false,
        blocked: false,
      });
    }
    const privateChatId = (userId: string) =>
      props.conversations.find(
        (chat) =>
          chat.accountId === props.accountId &&
          chat.chatType === "private" &&
          chat.counterpartId === userId,
      )?.chatId;
    for (const profile of profiles.values()) {
      const bot = knownMessages.some(
        (message) => message.senderId === profile.userId && message.senderType === "bot",
      );
      addCandidate({
        accountId: props.accountId,
        kind: bot ? "bot" : "person",
        id: profile.userId,
        name: profile.name?.trim() || profile.userId,
        avatarUrl: profile.avatarUrl,
        chatId: privateChatId(profile.userId),
        followed: false,
        blocked: false,
      });
    }
    for (const message of knownMessages) {
      if (message.accountId !== props.accountId || message.outbound) continue;
      const kind = message.senderType === "bot" ? "bot" : "person";
      const key = `${kind}:${message.senderId}`;
      if (candidates.has(key)) continue;
      addCandidate({
        accountId: props.accountId,
        kind,
        id: message.senderId,
        name: message.senderName?.trim() || message.senderId,
        avatarUrl: message.senderAvatarUrl,
        chatId: privateChatId(message.senderId),
        followed: false,
        blocked: false,
      });
    }
    return Array.from(candidates.values());
  })();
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
  function openAssistantMatter(matterId: string) {
    setFollow({});
    setFilter("all");
    setSelectedId(null);
    const matter = (props.matters ?? []).find((entry) => entry.id === matterId);
    if (matter) {
      void selectMatter(matter);
      return;
    }
    setSelectedMatterId(matterId);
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
  const availableModes = (props.modes ?? []).filter(
    (mode) => !mode.name.startsWith(`Workbench ${props.accountId} `),
  );
  const followUserId = (() => {
    if (!selected) return undefined;
    if (selected.chatType === "private") {
      if (conversation?.counterpartId) return conversation.counterpartId;
      if (!selected.outbound) return selected.senderId;
      return selectedMatter?.previewSenderId ?? selectedMatter?.senderIds[0];
    }
    if (!selected.outbound && selected.senderType !== "bot") return selected.senderId;
    if (selectedMatter?.previewSenderId && selectedMatter.previewSenderId !== props.accountId)
      return selectedMatter.previewSenderId;
    return undefined;
  })();
  const userFollowed = followUserId
    ? (props.config.watchedUserIds ?? []).includes(followUserId)
    : false;
  const groupFollowId = selected?.chatType === "group" ? selected.chatId : undefined;
  const groupFollowed = groupFollowId
    ? watchedGroups.some((chat) => chat.chatId === groupFollowId)
    : false;
  const substituteEnabled = Boolean(conversation?.settings?.substitute?.enabled);
  const substituteModeId = conversation?.settings?.substituteModeId ?? null;
  async function toggleUserFollow(userId: string, followed: boolean) {
    await act({
      op: "configure",
      accountId: props.accountId,
      config: {
        watchedUserIds: followed
          ? (props.config.watchedUserIds ?? []).filter((id) => id !== userId)
          : [...new Set([...(props.config.watchedUserIds ?? []), userId])],
      },
    });
  }
  async function toggleGroupFollow(chatId: string, followed: boolean) {
    await act({
      op: "configure",
      accountId: props.accountId,
      config: followed
        ? {
            watchedChatIds: (props.config.watchedChatIds ?? []).filter((id) => id !== chatId),
            excludedWatchedChatIds: [
              ...new Set([...(props.config.excludedWatchedChatIds ?? []), chatId]),
            ],
          }
        : {
            watchedChatIds: [...new Set([...(props.config.watchedChatIds ?? []), chatId])],
            excludedWatchedChatIds: (props.config.excludedWatchedChatIds ?? []).filter(
              (id) => id !== chatId,
            ),
          },
    });
  }
  async function setSubstitute(enabled: boolean, modeId?: string) {
    if (!selected) return;
    const current = conversation?.settings?.substitute;
    await act({
      op: "conversation",
      accountId: props.accountId,
      chatId: selected.chatId,
      settings: {
        ...(modeId ? { substituteModeId: modeId } : {}),
        substitute: { ...current, enabled, sendMode: current?.sendMode ?? "review" },
      },
    });
    setSubstitutePicker(false);
  }
  function chooseSubstitute() {
    let modeId: string | null = null;
    if (
      substituteModeId &&
      (availableModes.length === 0 || availableModes.some((mode) => mode.id === substituteModeId))
    )
      modeId = substituteModeId;
    else if (availableModes.length === 1) modeId = availableModes[0]!.id;
    if (modeId) {
      void setSubstitute(true, modeId);
      return;
    }
    if (availableModes.length > 1) {
      setSubstitutePicker((value) => !value);
      return;
    }
    setError("请先在飞书渠道配置替身模式，再设置会话替身。");
  }
  async function copyChatName() {
    if (!selected) return;
    const name = messageChatDisplay(selected).name;
    try {
      await copyToClipboard(name);
      if (alive.current) setCopiedChatName(true);
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  // oxlint-disable-next-line complexity -- Delegation starts, stores and routes the background handoff or legacy synchronous result.
  async function delegateMatter(
    matter: LarkWorkbenchMatter,
    subMatterIds?: string[],
    prompt?: string,
    openResult = true,
  ) {
    setHandoffBusy(matter.id);
    setError(null);
    try {
      const instruction = prompt?.trim();
      const response = await props.request({
        op: "handle_matter",
        accountId: props.accountId,
        matterId: matter.id,
        ...(subMatterIds?.length ? { subMatterIds } : {}),
        ...(instruction ? { prompt: instruction } : {}),
        sendMode: handoffMode,
        detach: true,
      });
      if (response.error) throw new Error(response.error);
      const startedStatus =
        response.handoff?.status ?? (response.handoff?.text.trim() ? "ready" : "running");
      if (response.handoff)
        setHandoffState(matter.id, {
          ...response.handoff,
          agentId: response.agentId ?? response.handoff.agentId,
          status: startedStatus,
          receipt: response.receipt,
        });
      if (openResult && handoffMode === "review" && response.handoff) {
        if (selectedMatter?.id !== matter.id) await selectMatter(matter);
        setPanel("ai");
      } else if (response.handoff && startedStatus === "running") {
        if (alive.current) props.onRefresh();
      } else {
        if (alive.current) props.onRefresh();
        if (openResult && response.receipt?.state !== "sent") {
          const message = response.receipt?.error ?? "AI 已处理，发送结果尚未确认。";
          if (alive.current) setError(message);
        }
      }
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (alive.current) setHandoffBusy(null);
    }
  }
  async function delegateSelectedMatters() {
    const targets = selectedMatters;
    if (!targets.length) return;
    const instruction = aiInstruction.trim();
    for (const matter of targets) {
      await delegateMatter(matter, undefined, instruction, false);
    }
    if (alive.current) {
      setAiInstruction("");
      setCheckedMatters([]);
      props.onRefresh();
    }
  }
  const detail = selected ? (
    <>
      <View style={styles.detailHeader}>
        <View style={styles.detailHeaderTop}>
          {compact ? (
            <Button
              size="sm"
              variant="ghost"
              leftIcon={ArrowLeft}
              onPress={() => {
                setSelectedId(null);
                setSelectedMatterId(null);
              }}
            >
              返回列表
            </Button>
          ) : null}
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
        </View>
        {compact ? (
          <SegmentedControl
            size="sm"
            fill
            options={[
              { value: "source", label: "原始消息" },
              { value: "ai", label: "AI 面板" },
            ]}
            value={panel}
            onValueChange={setPanel}
          />
        ) : null}
        <View style={styles.detailHeaderActions}>
          {selectedMatter ? (
            <Button
              size="sm"
              variant="outline"
              leftIcon={Check}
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
              leftIcon={Check}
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
          {selected.chatType === "group" ? (
            <Button
              size="sm"
              variant="ghost"
              leftIcon={Copy}
              disabled={busy}
              accessibilityLabel={copiedChatName ? "已复制群名" : "复制群名"}
              onPress={() => void copyChatName()}
            >
              {copiedChatName ? "已复制群名" : "复制群名"}
            </Button>
          ) : null}
          {followUserId && followUserId !== props.accountId ? (
            <Button
              size="sm"
              variant="ghost"
              leftIcon={userFollowed ? UserMinus : UserPlus}
              disabled={busy}
              onPress={() => void toggleUserFollow(followUserId, userFollowed)}
            >
              {userFollowed ? "取消关注用户" : "关注用户"}
            </Button>
          ) : null}
          {groupFollowId ? (
            <Button
              size="sm"
              variant="ghost"
              leftIcon={Users}
              disabled={busy}
              onPress={() => void toggleGroupFollow(groupFollowId, groupFollowed)}
            >
              {groupFollowed ? "取消关注群聊" : "关注群聊"}
            </Button>
          ) : null}
          {substituteEnabled ? (
            <Button
              size="sm"
              variant="ghost"
              leftIcon={Bot}
              disabled={busy}
              onPress={() => void setSubstitute(false)}
            >
              取消替身
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              leftIcon={Bot}
              disabled={busy}
              onPress={chooseSubstitute}
            >
              设置替身
            </Button>
          )}
          {filter === "board" ? (
            <Button
              size="sm"
              variant="ghost"
              leftIcon={LayoutGrid}
              onPress={() => {
                setSelectedMatterId(null);
                setSelectedId(null);
                setSubstitutePicker(false);
              }}
            >
              返回看板
            </Button>
          ) : null}
          {props.onConfigureConversation && conversation ? (
            <Button
              size="sm"
              variant="ghost"
              leftIcon={Settings2}
              onPress={() => props.onConfigureConversation?.(conversation)}
            >
              会话设置
            </Button>
          ) : null}
        </View>
      </View>
      {substitutePicker ? (
        <View style={styles.detailSummary} testID="workbench-substitute-picker">
          <Text style={styles.muted}>选择替身模式</Text>
          <View style={styles.row}>
            {availableModes.map((mode) => (
              <Button
                key={mode.id}
                size="sm"
                variant="outline"
                disabled={busy}
                onPress={() => void setSubstitute(true, mode.id)}
              >
                {mode.name}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onPress={() => setSubstitutePicker(false)}>
              取消选择
            </Button>
          </View>
        </View>
      ) : null}
      {detailExpanded ? (
        <View style={styles.detailSummary}>
          <Text style={styles.muted}>
            当前账号：{props.accountId} ·{" "}
            {selected.threadId ? `话题 ${selected.threadId}` : "当前会话"}
          </Text>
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
            chatLabel={messageChatDisplay(selected).name}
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
            label="调整原始消息与事项/AI 列宽"
          />
        ) : null}
        {!compact || panel === "ai" ? (
          <AiPanel
            key={`ai:${selectedMatter?.id ?? `${selected.chatId}:${selected.threadId ?? ""}`}`}
            {...props}
            messages={matterMode ? knownMessages : props.messages}
            selected={selected}
            matter={selectedMatter}
            handoffMode={handoffMode}
            onHandoffModeChange={setHandoffMode}
            handoffBusyId={handoffBusy}
            checkedSubMatters={selectedSubMatterIds}
            onToggleSubMatter={(id) =>
              setCheckedSubMatters((value) =>
                value.includes(id) ? value.filter((entry) => entry !== id) : [...value, id],
              )
            }
            onDelegate={(matter, subMatterIds) => void delegateMatter(matter, subMatterIds)}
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
  if (filter === "assistant")
    return (
      <View style={styles.root} testID="lark-workbench-inbox">
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
        {compact ? (
          <ScrollView
            horizontal
            style={styles.compactNavigation}
            contentContainerStyle={styles.compactNavigationContent}
          >
            {navigationItems.map((item) => (
              <NavigationItem
                key={item.id}
                id={item.id}
                label={item.label}
                active={item.id === filter}
                compact
                count={navigationCount(item.id, props.counts)}
                onPress={() => {
                  setFilter(item.id);
                  setSelectedId(null);
                  setSelectedMatterId(null);
                }}
              />
            ))}
          </ScrollView>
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
                  count={navigationCount(item.id, props.counts)}
                  onPress={() => {
                    setFilter(item.id);
                    setSelectedId(null);
                    setSelectedMatterId(null);
                  }}
                />
              ))}
            </ScrollView>
          ) : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <WorkbenchAssistant
              key={props.accountId}
              accountId={props.accountId}
              status={props.assistantStatus}
              digest={props.assistantDigest}
              request={props.request}
              onOpenAgent={props.onOpenAgent}
              onOpenMatter={openAssistantMatter}
            />
          </View>
        </View>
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
                count={navigationCount(item.id, props.counts)}
                onPress={() => {
                  setFilter(item.id);
                  setSelectedId(null);
                  setSelectedMatterId(null);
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
              <ScrollView
                horizontal
                style={styles.compactNavigation}
                contentContainerStyle={styles.compactNavigationContent}
              >
                {navigationItems.map((item) => (
                  <NavigationItem
                    key={item.id}
                    id={item.id}
                    label={item.label}
                    active={item.id === filter}
                    compact
                    count={navigationCount(item.id, props.counts)}
                    onPress={() => {
                      setFilter(item.id);
                      setSelectedId(null);
                      setSelectedMatterId(null);
                      setFollow({});
                    }}
                  />
                ))}
              </ScrollView>
            ) : null}
            {filter === "contacts" ? (
              <WorkbenchContacts
                config={props.config}
                contacts={props.contacts ?? []}
                candidates={contactCandidates}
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
                  setSelectedMatterId(null);
                }}
                onViewMessages={(contact) => {
                  setFollow(
                    contact.kind === "group"
                      ? { chatId: contact.chatId ?? contact.id }
                      : { senderId: contact.id },
                  );
                  setFilter(contact.kind === "bot" ? "bot_private" : "messages");
                  setSelectedId(null);
                  setSelectedMatterId(null);
                }}
              />
            ) : (
              <>
                <View
                  style={styles.toolbar}
                  testID={boardMode ? "workbench-board-toolbar" : "workbench-followed"}
                >
                  {boardMode ? (
                    <View style={styles.sectionCard}>
                      <View style={styles.sectionHeader}>
                        <Text style={styles.title}>事项看板</Text>
                        <Text style={styles.muted}>仅展示 AI 已总结事项</Text>
                      </View>
                      <View style={styles.row}>
                        <Text style={styles.muted}>AI 处理结果：</Text>
                        <Button
                          size="sm"
                          variant={handoffMode === "review" ? "secondary" : "ghost"}
                          onPress={() => setHandoffMode("review")}
                        >
                          审核后发送
                        </Button>
                        <Button
                          size="sm"
                          variant={handoffMode === "auto" ? "secondary" : "ghost"}
                          onPress={() => setHandoffMode("auto")}
                        >
                          直接发送
                        </Button>
                      </View>
                      <FormTextInput
                        accessibilityLabel="看板 AI 指令"
                        placeholder="可选：输入更具体的 AI 指令，例如先确认时间再回复"
                        value={aiInstruction}
                        editable={!busy && !handoffBusy}
                        onChangeText={setAiInstruction}
                        multiline
                      />
                      <View style={styles.row}>
                        <Text style={styles.muted}>已选 {selectedMatters.length} 个事项</Text>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy || !selectedMatters.length || Boolean(handoffBusy)}
                          onPress={() => void delegateSelectedMatters()}
                        >
                          委派所选事项给 AI
                        </Button>
                      </View>
                    </View>
                  ) : null}
                  {!boardMode ? (
                    <View style={styles.sectionCard}>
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
                      {follow.chatId || follow.senderId ? (
                        <View style={styles.row} testID="workbench-contact-filter">
                          <Text style={styles.muted}>当前仅显示所选联系人的事项和消息</Text>
                          <Button size="sm" variant="outline" onPress={() => setFollow({})}>
                            查看全部
                          </Button>
                        </View>
                      ) : null}
                      {addFollow ? (
                        <>
                          <Text style={styles.muted}>选择当前已加载消息中的用户或当前账号群聊</Text>
                          <ScrollView style={styles.chooser}>
                            {availableUsers
                              .filter(
                                (user) => !(props.config.watchedUserIds ?? []).includes(user.id),
                              )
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
                              <WorkbenchAvatar
                                name={user.name}
                                url={user.avatarUrl}
                                size={38}
                                shape="circle"
                              />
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
                              <WorkbenchAvatar name={bot.name} url={bot.avatarUrl} size={38} />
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
                              <WorkbenchAvatar name={chat.name} url={chat.avatarUrl} size={38} />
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
                    </View>
                  ) : null}
                  <View style={styles.filterBar}>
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
                  </View>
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
                      {viewHintText(filter) ? (
                        <Text style={styles.muted}>{viewHintText(filter)}</Text>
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
                              setCheckedMatters(visibleMatters.map((matter) => matter.id))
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
                          {!boardMode ? (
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
                          ) : null}
                        </View>
                      ) : null}
                      {!matterMode && meetingView ? (
                        <Text style={styles.muted}>
                          无事项会议默认需要手动标记完成；可在工作台设置中改为自动完成。
                        </Text>
                      ) : null}
                      {!matterMode && !meetingView ? (
                        <View style={styles.row}>
                          <Button
                            variant="ghost"
                            onPress={() =>
                              setChecked(
                                visible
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
                      ) : null}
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
                      <Text style={styles.listSectionTitle}>关注事项</Text>
                      {topMatters.map((matter) => {
                        const display = matterChatDisplay(matter);
                        return (
                          <Pressable
                            key={matter.id}
                            highlightStyle={styles.selected}
                            accessibilityRole="button"
                            accessibilityLabel={`关注事项 ${display.name}`}
                            testID={`workbench-followed-matter-${matter.id}`}
                            onPress={() => void selectMatter(matter)}
                            style={styles.listRow}
                          >
                            <WorkbenchAvatar
                              name={display.name}
                              url={display.avatarUrl}
                              size={36}
                              shape={matter.chatType === "private" ? "circle" : "rounded"}
                            />
                            <View style={styles.rowBody}>
                              <View style={styles.rowTitleLine}>
                                <Text numberOfLines={1} style={styles.rowTitle}>
                                  {display.name}
                                </Text>
                                <Text style={styles.rowTime}>
                                  {formatSystemDateTime(matter.lastMessageAt, {
                                    month: "numeric",
                                    day: "numeric",
                                    hour: "numeric",
                                    minute: "2-digit",
                                  })}
                                </Text>
                              </View>
                              <Text numberOfLines={2} style={styles.rowPreview}>
                                {matter.preview}
                              </Text>
                              <View style={styles.rowMeta}>
                                <View style={[styles.chip, styles.chipInfo]}>
                                  <Text style={[styles.chipText, styles.chipInfoText]}>关注</Text>
                                </View>
                              </View>
                            </View>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}
                  {!matterMode && topMessages.length ? (
                    <View testID="workbench-followed-messages">
                      <Text style={styles.listSectionTitle}>关注消息</Text>
                      {topMessages.map((message) => {
                        const display = messageChatDisplay(message);
                        return (
                          <Pressable
                            key={message.id}
                            highlightStyle={styles.selected}
                            accessibilityRole="button"
                            accessibilityLabel={`关注消息 ${display.name}`}
                            testID={`workbench-followed-message-${message.id}`}
                            onPress={() => {
                              setSelectedMatterId(null);
                              setSelectedId(message.id);
                            }}
                            style={styles.listRow}
                          >
                            <WorkbenchAvatar
                              name={display.name}
                              url={display.avatarUrl}
                              size={36}
                              shape={message.chatType === "private" ? "circle" : "rounded"}
                            />
                            <View style={styles.rowBody}>
                              <View style={styles.rowTitleLine}>
                                <Text numberOfLines={1} style={styles.rowTitle}>
                                  {display.name} · {sender(message).name}
                                </Text>
                                <Text style={styles.rowTime}>
                                  {formatSystemDateTime(message.createTime, {
                                    month: "numeric",
                                    day: "numeric",
                                    hour: "numeric",
                                    minute: "2-digit",
                                  })}
                                </Text>
                              </View>
                              <Text numberOfLines={2} style={styles.rowPreview}>
                                {message.deleted ? "消息已撤回" : message.content}
                              </Text>
                              <View style={styles.rowMeta}>
                                <View style={[styles.chip, styles.chipInfo]}>
                                  <Text style={[styles.chipText, styles.chipInfoText]}>关注</Text>
                                </View>
                              </View>
                            </View>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}
                  {meetingView ? (
                    <>
                      <Text style={styles.listSectionTitle}>
                        即将开始的会议 · {upcomingMeetings.length}
                      </Text>
                      {upcomingMeetings.map((meeting) => (
                        <View
                          key={meeting.id}
                          style={styles.listCard}
                          testID={`workbench-meeting-${meeting.id}`}
                        >
                          <Text style={styles.title}>{meeting.title}</Text>
                          <Text style={styles.muted}>
                            {meetingStatusLabel(meeting)} · {meetingTimeLabel(meeting)}
                            {meeting.chatName ? ` · ${meeting.chatName}` : ""}
                          </Text>
                          <Text style={styles.muted}>会前准备</Text>
                          <MeetingPreparation meeting={meeting} styles={styles} />
                          {meeting.summaryError ? (
                            <Text style={styles.error}>{meeting.summaryError}</Text>
                          ) : null}
                          <View style={styles.row}>
                            {meeting.matterId ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busy}
                                onPress={() =>
                                  void act({
                                    op: "refresh_matter",
                                    accountId: props.accountId,
                                    matterId: meeting.matterId!,
                                  })
                                }
                              >
                                更新会前准备
                              </Button>
                            ) : null}
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onPress={() =>
                                void act({
                                  op: "complete_meeting",
                                  accountId: props.accountId,
                                  meetingIds: [meeting.id],
                                  completed: true,
                                })
                              }
                            >
                              标记会议已完成
                            </Button>
                          </View>
                        </View>
                      ))}
                      {!upcomingMeetings.length ? (
                        <Text style={[styles.muted, styles.content]}>暂无即将开始的会议</Text>
                      ) : null}
                      <Text style={styles.listSectionTitle}>
                        已完成的会议 · {completedMeetings.length}
                      </Text>
                      {completedMeetings.map((meeting) => (
                        <View
                          key={meeting.id}
                          style={styles.listCard}
                          testID={`workbench-meeting-${meeting.id}`}
                        >
                          <Text style={styles.title}>{meeting.title}</Text>
                          <Text style={styles.muted}>
                            {meetingStatusLabel(meeting)} · {meetingTimeLabel(meeting)}
                            {meeting.chatName ? ` · ${meeting.chatName}` : ""}
                          </Text>
                          <View style={styles.row}>
                            {meeting.minutesUrl ? (
                              <Button
                                size="sm"
                                variant="outline"
                                onPress={() => void openExternalUrl(meeting.minutesUrl!)}
                              >
                                申请会议纪要权限
                              </Button>
                            ) : (
                              <Text style={styles.muted}>暂无会议纪要链接</Text>
                            )}
                            {meeting.hasMinutes ? (
                              <Text style={styles.muted}>已收到纪要消息</Text>
                            ) : null}
                          </View>
                          {meeting.noMatters ? (
                            <Text
                              style={styles.text}
                              testID={`workbench-meeting-no-matters-${meeting.id}`}
                            >
                              无事项
                            </Text>
                          ) : null}
                          {meeting.summaryError ? (
                            <Text style={styles.error}>{meeting.summaryError}</Text>
                          ) : null}
                          <MeetingMatters meeting={meeting} styles={styles} />
                          <View style={styles.row}>
                            {meeting.matterId ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busy}
                                onPress={() =>
                                  void act({
                                    op: "refresh_matter",
                                    accountId: props.accountId,
                                    matterId: meeting.matterId!,
                                  })
                                }
                              >
                                更新会议总结
                              </Button>
                            ) : null}
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onPress={() =>
                                void act({
                                  op: "complete_meeting",
                                  accountId: props.accountId,
                                  meetingIds: [meeting.id],
                                  completed: !meeting.completed,
                                })
                              }
                            >
                              {meeting.completed ? "恢复为未完成" : "标记已完成"}
                            </Button>
                            {meeting.autoCompleted ? (
                              <Text style={styles.muted}>已按设置自动完成</Text>
                            ) : null}
                          </View>
                        </View>
                      ))}
                      {!completedMeetings.length ? (
                        <Text style={[styles.muted, styles.content]}>暂无已完成的会议</Text>
                      ) : null}
                      {props.hasMore ? (
                        <Button variant="ghost" disabled={props.busy} onPress={props.onLoadMore}>
                          加载更多会议
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                  {!meetingView && matterMode ? (
                    <>
                      {matterRows.map(
                        // oxlint-disable-next-line complexity -- Matter row keeps compact card, selection, grouping and board actions together.
                        (matter, index) => {
                          const previewSenderId = matter.previewSenderId;
                          const previewSender = previewSenderId
                            ? profiles.get(previewSenderId)
                            : undefined;
                          const previewSenderName =
                            previewSender?.name ||
                            matter.previewSenderName ||
                            previewSenderId ||
                            "";
                          const matterIdentity = matterChatDisplay(matter);
                          const matterChatName = matterIdentity.name;
                          const matterChecked = checkedMatters.includes(matter.id);
                          return (
                            <View key={matter.id}>
                              {grouped && matterRows[index - 1]?.chatId !== matter.chatId ? (
                                <Text style={styles.listSectionTitle}>{matterChatName}</Text>
                              ) : null}
                              <View
                                style={[
                                  styles.matterCard,
                                  selectedMatterId === matter.id && styles.listRowSelected,
                                ]}
                              >
                                <View style={styles.matterRow}>
                                  <Pressable
                                    highlightStyle={styles.selected}
                                    accessibilityRole="checkbox"
                                    accessibilityLabel={`选择事项 ${matter.id}`}
                                    accessibilityState={{ checked: matterChecked }}
                                    onPress={() =>
                                      setCheckedMatters((value) =>
                                        value.includes(matter.id)
                                          ? value.filter((id) => id !== matter.id)
                                          : [...value, matter.id],
                                      )
                                    }
                                    style={[
                                      styles.rowCheck,
                                      matterChecked && styles.rowCheckActive,
                                    ]}
                                  >
                                    {matterChecked ? (
                                      <Text style={styles.rowCheckText}>✓</Text>
                                    ) : null}
                                  </Pressable>
                                  <Pressable
                                    highlightStyle={styles.selected}
                                    accessibilityRole="button"
                                    testID={`workbench-matter-${matter.id}`}
                                    onPress={() => void selectMatter(matter)}
                                    style={styles.rowMain}
                                  >
                                    <View style={styles.rowTitleLine}>
                                      <WorkbenchAvatar
                                        name={matterChatName}
                                        url={matterIdentity.avatarUrl}
                                        size={36}
                                        shape={matter.chatType === "private" ? "circle" : "rounded"}
                                      />
                                      <View style={styles.rowBody}>
                                        <View style={styles.rowTitleLine}>
                                          <Text numberOfLines={1} style={styles.rowTitle}>
                                            {matterChatName}
                                            {matter.chatType === "group" && previewSenderName
                                              ? ` · ${previewSenderName}`
                                              : ""}
                                          </Text>
                                          <Text style={styles.rowTime}>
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
                                        </View>
                                        <Text numberOfLines={1} style={styles.rowPreview}>
                                          {matter.preview}
                                        </Text>
                                        {matter.categories.length || matter.completed ? (
                                          <View style={styles.rowMeta}>
                                            {matter.categories.map((category) => (
                                              <View key={category} style={styles.chip}>
                                                <Text style={styles.chipText}>
                                                  {navigationItems.find(
                                                    (item) => item.id === category,
                                                  )?.label ?? category}
                                                </Text>
                                              </View>
                                            ))}
                                            {matter.completed ? (
                                              <View style={[styles.chip, styles.chipSuccess]}>
                                                <Text
                                                  style={[styles.chipText, styles.chipSuccessText]}
                                                >
                                                  已完成
                                                </Text>
                                              </View>
                                            ) : null}
                                          </View>
                                        ) : null}
                                      </View>
                                    </View>
                                  </Pressable>
                                </View>
                                {boardMode ? (
                                  <View style={styles.matterExtra}>
                                    <Text selectable style={styles.text}>
                                      {matter.summary}
                                    </Text>
                                    {matter.subMatters.slice(0, 3).map((subMatter) => (
                                      <Text key={subMatter.id} style={styles.muted}>
                                        · {subMatter.title}
                                      </Text>
                                    ))}
                                    <View style={styles.row}>
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={busy}
                                        onPress={() =>
                                          void act({
                                            op: "complete_matter",
                                            accountId: props.accountId,
                                            matterIds: [matter.id],
                                            completed: true,
                                          })
                                        }
                                      >
                                        标记已完成
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        disabled={
                                          handoffBusy === matter.id ||
                                          handoffs[matter.id]?.status === "running"
                                        }
                                        onPress={() =>
                                          void delegateMatter(
                                            matter,
                                            undefined,
                                            aiInstruction.trim() || undefined,
                                          )
                                        }
                                      >
                                        {handoffBusy === matter.id ||
                                        handoffs[matter.id]?.status === "running"
                                          ? "AI 处理中…"
                                          : "委派 AI 处理"}
                                      </Button>
                                    </View>
                                    {handoffs[matter.id] ? (
                                      <>
                                        {handoffs[matter.id]!.text.trim() ? (
                                          <Text selectable style={styles.text}>
                                            {handoffs[matter.id]!.text}
                                          </Text>
                                        ) : null}
                                        <View style={styles.row}>
                                          <Text
                                            style={
                                              handoffs[matter.id]!.status === "error" ||
                                              handoffs[matter.id]!.receipt?.state === "failed" ||
                                              handoffs[matter.id]!.receipt?.state === "unknown"
                                                ? styles.error
                                                : styles.muted
                                            }
                                          >
                                            {handoffStatusText(handoffs[matter.id]!)}
                                          </Text>
                                          {handoffs[matter.id]!.agentId ? (
                                            <Button
                                              size="sm"
                                              variant="ghost"
                                              onPress={() =>
                                                props.onOpenAgent(handoffs[matter.id]!.agentId!)
                                              }
                                            >
                                              打开 AI 会话
                                            </Button>
                                          ) : null}
                                        </View>
                                      </>
                                    ) : null}
                                  </View>
                                ) : null}
                              </View>
                            </View>
                          );
                        },
                      )}
                      {!matterRows.length && !topMatters.length ? (
                        <Text style={[styles.muted, styles.content]}>当前范围没有事项</Text>
                      ) : null}
                      {props.hasMore ? (
                        <Button variant="ghost" disabled={props.busy} onPress={props.onLoadMore}>
                          加载更多事项
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                  {!meetingView && !matterMode ? (
                    <>
                      {rows.map((message, index) => {
                        const display = messageChatDisplay(message);
                        const messageSender = sender(message);
                        const messageChecked = checked.includes(message.id);
                        return (
                          <View key={message.id}>
                            {grouped && rows[index - 1]?.chatId !== message.chatId ? (
                              <Text style={styles.listSectionTitle}>{display.name}</Text>
                            ) : null}
                            <View
                              style={[
                                styles.matterCard,
                                selectedId === message.id && styles.listRowSelected,
                              ]}
                            >
                              <View style={styles.matterRow}>
                                {message.categories.length > 0 ? (
                                  <Pressable
                                    highlightStyle={styles.selected}
                                    accessibilityRole="checkbox"
                                    accessibilityLabel={`选择事项 ${message.id}`}
                                    accessibilityState={{ checked: messageChecked }}
                                    onPress={() =>
                                      setChecked((value) =>
                                        value.includes(message.id)
                                          ? value.filter((id) => id !== message.id)
                                          : [...value, message.id],
                                      )
                                    }
                                    style={[
                                      styles.rowCheck,
                                      messageChecked && styles.rowCheckActive,
                                    ]}
                                  >
                                    {messageChecked ? (
                                      <Text style={styles.rowCheckText}>✓</Text>
                                    ) : null}
                                  </Pressable>
                                ) : (
                                  <View style={styles.rowCheckSpacer} />
                                )}
                                <View style={styles.rowMain}>
                                  <View style={styles.rowTitleLine}>
                                    {chatIdentity(message)}
                                    <Text style={styles.rowTime}>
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
                                  </View>
                                  {message.chatType === "group" ? (
                                    <WorkbenchIdentity
                                      name={messageSender.name}
                                      avatarUrl={messageSender.avatarUrl}
                                      size={20}
                                      secondary
                                      onPress={() =>
                                        openProfile(
                                          message.senderId,
                                          messageSender.name,
                                          messageSender.avatarUrl,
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
                                    <Text numberOfLines={3} style={styles.text}>
                                      {message.deleted ? "消息已撤回" : message.content}
                                    </Text>
                                    {message.categories.length ||
                                    message.completed ||
                                    message.edited ? (
                                      <View style={styles.rowMeta}>
                                        {message.categories.map((category) => (
                                          <View key={category} style={styles.chip}>
                                            <Text style={styles.chipText}>
                                              {navigationItems.find((item) => item.id === category)
                                                ?.label ?? category}
                                            </Text>
                                          </View>
                                        ))}
                                        {message.completed ? (
                                          <View style={[styles.chip, styles.chipSuccess]}>
                                            <Text style={[styles.chipText, styles.chipSuccessText]}>
                                              已完成
                                            </Text>
                                          </View>
                                        ) : null}
                                        {message.edited ? (
                                          <View style={[styles.chip, styles.chipWarning]}>
                                            <Text style={[styles.chipText, styles.chipWarningText]}>
                                              已更新
                                            </Text>
                                          </View>
                                        ) : null}
                                      </View>
                                    ) : null}
                                  </Pressable>
                                </View>
                              </View>
                            </View>
                          </View>
                        );
                      })}
                      {!rows.length && !topMessages.length ? (
                        <Text style={[styles.muted, styles.content]}>当前范围没有消息</Text>
                      ) : null}
                      {props.hasMore ? (
                        <Button variant="ghost" disabled={props.busy} onPress={props.onLoadMore}>
                          加载更多消息
                        </Button>
                      ) : null}
                    </>
                  ) : null}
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

function meetingStatusLabel(meeting: LarkWorkbenchMeetingItem) {
  if (meeting.status === "ongoing") return "进行中";
  if (meeting.status === "completed") return "已完成";
  return "即将开始";
}
function meetingTimeLabel(meeting: LarkWorkbenchMeetingItem) {
  const dateOptions = {
    month: "numeric" as const,
    day: "numeric" as const,
    hour: "numeric" as const,
    minute: "2-digit" as const,
  };
  if (meeting.startTime && meeting.endTime)
    return `${formatSystemDateTime(meeting.startTime, dateOptions)} - ${formatSystemDateTime(meeting.endTime, { hour: "numeric", minute: "2-digit" })}`;
  if (meeting.startTime) return formatSystemDateTime(meeting.startTime, dateOptions);
  return "时间待定";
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
function MeetingPreparation({
  meeting,
  styles,
}: {
  meeting: LarkWorkbenchMeetingItem;
  styles: ReturnType<typeof useWorkbenchStyles>;
}) {
  if (meeting.summaryStatus !== "ready") {
    return <Text style={styles.muted}>{summaryStatusLabel(meeting.summaryStatus)}</Text>;
  }
  if (!meeting.summary && !meeting.subMatters.length) {
    return <Text style={styles.muted}>暂无需要提前准备的信息。</Text>;
  }
  return (
    <>
      {meeting.summary ? (
        <Text selectable style={styles.text}>
          {meeting.summary}
        </Text>
      ) : null}
      {meeting.subMatters.map((subMatter) => (
        <Text key={subMatter.id} style={styles.text}>
          · {subMatter.title}
          {subMatter.summary ? `：${subMatter.summary}` : ""}
        </Text>
      ))}
    </>
  );
}
function MeetingMatters({
  meeting,
  styles,
}: {
  meeting: LarkWorkbenchMeetingItem;
  styles: ReturnType<typeof useWorkbenchStyles>;
}) {
  if (meeting.summaryStatus !== "ready") {
    return <Text style={styles.muted}>{summaryStatusLabel(meeting.summaryStatus)}</Text>;
  }
  if (meeting.subMatters.length) {
    return (
      <>
        {meeting.subMatters.map((subMatter) => (
          <View key={subMatter.id} testID={`workbench-meeting-submatter-${subMatter.id}`}>
            <Text style={styles.text}>
              {subMatter.title} · {subMatter.status === "done" ? "已完成" : "未完成"}
            </Text>
            {subMatter.summary ? (
              <Text selectable style={styles.muted}>
                {subMatter.summary}
              </Text>
            ) : null}
          </View>
        ))}
      </>
    );
  }
  if (meeting.summary) {
    return (
      <Text selectable style={styles.text}>
        {meeting.summary}
      </Text>
    );
  }
  return <Text style={styles.muted}>无事项，请手动标记已完成。</Text>;
}
// oxlint-disable-next-line complexity -- Presentation includes summary, sub-matters, source history and inherited reply state.
function SourcePanel(
  props: InboxProps & {
    selected: LarkWorkbenchMessage;
    matter?: LarkWorkbenchMatter;
    matterMessages?: LarkWorkbenchMessage[];
    chatLabel: string;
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
  const { pickImages } = useImageAttachmentPicker();
  const [context, setContext] = useState<LarkWorkbenchMessage[]>([]);
  const [mentionsText, setMentionsText] = useState("");
  const [pickedImages, setPickedImages] = useState<PickedImageAttachmentInput[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mentionIds = mentionsText
    .split(/[\s,，;；]+/u)
    .map((id) => id.trim())
    .filter(Boolean);
  async function pickImagesForSend() {
    try {
      const images = await pickImages();
      if (images?.length) setPickedImages((current) => [...current, ...images].slice(0, 9));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadingNewer, setLoadingNewer] = useState(false);
  const [hasOlder, setHasOlder] = useState(false);
  const [matterOlderComplete, setMatterOlderComplete] = useState(false);
  const [matterNewerComplete, setMatterNewerComplete] = useState(false);
  const [history, setHistory] = useState<LarkWorkbenchSyncStatus | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const anchorYRef = useRef<number | null>(null);
  const scrollTargetRef = useRef<number | null>(null);
  const userScrolledRef = useRef(false);
  const lastProgrammaticScrollRef = useRef(0);
  const loadingOlderRef = useRef(false);
  const loadingNewerRef = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    anchorYRef.current = null;
    scrollTargetRef.current = null;
    userScrolledRef.current = false;
    lastProgrammaticScrollRef.current = 0;
    loadingOlderRef.current = false;
    loadingNewerRef.current = false;
    setContext([]);
    setHasOlder(false);
    setMatterOlderComplete(false);
    setMatterNewerComplete(false);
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
  const matterDisplayed = matter
    ? Array.from(
        new Map(
          [...(props.matterMessages ?? [selected]), ...context, selected].map((message) => [
            message.id,
            message,
          ]),
        ).values(),
      ).sort((a, b) => a.createTime - b.createTime || a.id.localeCompare(b.id))
    : undefined;
  async function send() {
    setBusy(true);
    setError(null);
    const transaction = useWorkbenchLocalState.getState().beginSend(key, text.trim());
    try {
      const outgoingImages = pending
        ? []
        : await Promise.all(pickedImages.map(pickedImageToSendImage));
      const outgoingMentions = pending ? [] : mentionIds;
      const result = await props.request({
        op: "send",
        accountId: props.accountId,
        chatId: selected.chatId,
        threadId: selected.threadId,
        ...(transaction.text ? { text: transaction.text } : {}),
        ...(outgoingMentions.length ? { mentions: outgoingMentions } : {}),
        ...(outgoingImages.length ? { images: outgoingImages } : {}),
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
      if (state === "sent") {
        setMentionsText("");
        setPickedImages([]);
        props.onRefresh();
      } else setError(result.receipt?.error ?? "发送结果尚未确认，请核对结果");
    } catch (reason) {
      useWorkbenchLocalState.getState().settleSend(key, transaction.id, "unknown");
      if (alive.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function loadMatterContext(direction: "older" | "newer") {
    if (busy) return;
    const loadingRef = direction === "older" ? loadingOlderRef : loadingNewerRef;
    if (loadingRef.current) return;
    const list = matterDisplayed ?? [selected];
    const anchor = direction === "older" ? list[0] : list.at(-1);
    if (!anchor) return;
    loadingRef.current = true;
    if (direction === "older") setLoadingOlder(true);
    else setLoadingNewer(true);
    try {
      const result = await request({
        op: "context",
        accountId,
        chatId: selected.chatId,
        messageId: anchor.messageId,
        direction,
        limit: 50,
      });
      if (!alive.current) return;
      if (result.error) throw new Error(result.error);
      const batch = result.messages ?? [];
      setContext((old) => mergeWorkbenchMessages(old, batch));
      props.onContext(batch);
      const complete = !result.hasMore || !batch.length;
      if (direction === "older") setMatterOlderComplete(complete);
      else setMatterNewerComplete(complete);
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      loadingRef.current = false;
      if (alive.current) {
        if (direction === "older") setLoadingOlder(false);
        else setLoadingNewer(false);
      }
    }
  }
  async function loadOlder() {
    if (loadingOlderRef.current || busy) return;
    if (matter) {
      await loadMatterContext("older");
      return;
    }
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
  const applyAnchor = useCallback(() => {
    if (userScrolledRef.current) return;
    const anchor = anchorYRef.current;
    if (anchor === null) return;
    const target = Math.max(0, anchor - 24);
    scrollTargetRef.current = target;
    lastProgrammaticScrollRef.current = Date.now();
    scrollRef.current?.scrollTo({ y: target, animated: false });
  }, []);
  useEffect(() => {
    const timers = [0, 80, 240, 600, 1200].map((delay) =>
      setTimeout(() => {
        if (alive.current) applyAnchor();
      }, delay),
    );
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [selected.id, selected.messageId, applyAnchor]);
  function handleScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const target = scrollTargetRef.current;
    const nearTarget = target !== null && Math.abs(contentOffset.y - target) <= 8;
    if (!nearTarget && Date.now() - lastProgrammaticScrollRef.current > 350) {
      if (anchorYRef.current !== null) {
        userScrolledRef.current = true;
        scrollTargetRef.current = null;
      }
    }
    if (matter) {
      if (contentOffset.y <= 80 && !matterOlderComplete) void loadMatterContext("older");
      if (
        contentSize.height > 0 &&
        contentOffset.y + layoutMeasurement.height >= contentSize.height - 80 &&
        !matterNewerComplete
      )
        void loadMatterContext("newer");
      return;
    }
    if (contentOffset.y <= 80 && hasOlder) void loadOlder();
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
  const displayedMessages = matter ? (matterDisplayed ?? [selected]) : displayed;
  return (
    <View testID="workbench-source-panel" style={[styles.panel, { flex: props.panelFlex }]}>
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.content}
        onScroll={handleScroll}
        onContentSizeChange={() => applyAnchor()}
        scrollEventThrottle={100}
        testID="workbench-source-scroll"
      >
        <View style={styles.sectionHeader}>
          <Text style={styles.title}>原始飞书消息</Text>
          <Text style={styles.muted}>{displayedMessages.length} 条</Text>
        </View>
        {matter ? (
          <View style={styles.sectionCard}>
            <Text style={styles.muted}>
              本事项由 {matter.messageCount} 条消息组成，已与事项一同保存在本机。
            </Text>
            <Text style={styles.muted}>
              上下滚动可继续读取该会话前后消息；仅本次浏览，不落本地缓存，也不会触发自动任务。
            </Text>
            {!matterOlderComplete ? (
              <Button
                size="sm"
                variant="outline"
                leftIcon={History}
                disabled={loadingOlder || busy}
                onPress={() => void loadMatterContext("older")}
              >
                {loadingOlder ? "正在加载更早消息" : "加载更早消息"}
              </Button>
            ) : null}
          </View>
        ) : (
          <View style={styles.sectionCard}>
            <Button
              size="sm"
              variant="outline"
              leftIcon={History}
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
                size="sm"
                variant="ghost"
                disabled={loadingOlder || busy}
                onPress={() => void loadOlder()}
              >
                {loadingOlder ? "正在加载更早消息" : "加载更早消息"}
              </Button>
            ) : null}
          </View>
        )}
        {displayedMessages.map((message) => (
          <View
            style={[styles.chatMessage, message.id === selected.id && styles.chatMessageSelected]}
            key={message.id}
            testID={`workbench-source-${message.id}`}
            onLayout={
              message.id === selected.id
                ? (event) => {
                    anchorYRef.current = event.nativeEvent.layout.y;
                    applyAnchor();
                  }
                : undefined
            }
          >
            <View style={styles.chatMessageMeta}>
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
                size={30}
                onPress={() =>
                  props.onProfile(
                    message.senderId,
                    message.senderName || message.senderId,
                    message.senderAvatarUrl,
                  )
                }
              />
              <Text style={styles.chatMessageTime}>{formatSystemDateTime(message.createTime)}</Text>
            </View>
            <View style={styles.chatBubble}>
              <WorkbenchMessageContent message={message} accountId={accountId} request={request} />
            </View>
            {message.edited ? <Text style={styles.muted}>消息已更新，总结需刷新</Text> : null}
          </View>
        ))}
        {matter && !matterNewerComplete ? (
          <Button
            variant="ghost"
            disabled={loadingNewer || busy}
            onPress={() => void loadMatterContext("newer")}
          >
            {loadingNewer ? "正在加载更新消息" : "加载更新消息"}
          </Button>
        ) : null}
      </ScrollView>
      <View style={styles.editor}>
        <Text style={styles.muted}>
          以 {props.accountId} 发送到 {props.chatLabel}
          {selected.threadId ? " · 原话题" : ""}
        </Text>
        <View style={styles.composerBox}>
          <FormTextInput
            multiline
            accessibilityLabel="飞书消息"
            placeholder="发送飞书消息"
            value={text}
            editable={localReady && !pending && !busy}
            onChangeText={(value) => setDraft(key, value)}
          />
          <FormTextInput
            accessibilityLabel="@用户 ID"
            placeholder="@用户 ID（多个用逗号分隔）"
            value={mentionsText}
            editable={localReady && !pending && !busy}
            onChangeText={setMentionsText}
          />
          <View style={styles.row}>
            <Button
              size="sm"
              variant="outline"
              leftIcon={ImagePlus}
              disabled={!localReady || Boolean(pending) || busy || pickedImages.length >= 9}
              onPress={() => void pickImagesForSend()}
            >
              添加图片{pickedImages.length ? `（${pickedImages.length}/9）` : ""}
            </Button>
            {pickedImages.length ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || Boolean(pending)}
                onPress={() => setPickedImages([])}
              >
                清除图片
              </Button>
            ) : null}
            {pickedImages.length ? (
              <Text numberOfLines={1} style={styles.muted}>
                {pickedImages
                  .map((image, index) => image.fileName || `图片 ${index + 1}`)
                  .join("、")}
              </Text>
            ) : null}
          </View>
          {error ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          ) : null}
          <Button
            style={styles.sendButton}
            leftIcon={Send}
            disabled={
              !localReady ||
              (!text.trim() && !pickedImages.length && !pending) ||
              busy ||
              (!pending && selected.deleted)
            }
            onPress={() => void send()}
          >
            {pending ? "核对发送结果" : "发送飞书消息"}
          </Button>
        </View>
      </View>
    </View>
  );
}

// oxlint-disable-next-line complexity -- Presentation includes inherited routing, source coverage and result states.
function AiPanel(
  props: InboxProps & {
    selected: LarkWorkbenchMessage;
    matter?: LarkWorkbenchMatter;
    panelFlex: number;
    handoffMode: "review" | "auto";
    onHandoffModeChange: (mode: "review" | "auto") => void;
    handoffBusyId?: string | null;
    checkedSubMatters: string[];
    onToggleSubMatter: (id: string) => void;
    onDelegate: (matter: LarkWorkbenchMatter, subMatterIds?: string[]) => void;
    onSelectSource: (id: string) => void;
  },
) {
  const styles = useWorkbenchStyles();
  const { selected, matter } = props;
  const key = draftKey(
    props.serverId,
    props.accountId,
    matter?.chatId ?? selected.chatId,
    matter ? `matter:${matter.id}` : selected.threadId,
    "ai",
  );
  const prompt = useWorkbenchLocalState((state) => state.drafts[key] ?? "");
  const setDraft = useWorkbenchLocalState((state) => state.setDraft);
  const result = useWorkbenchLocalState((state) => state.ai[key]);
  const sourceVersion = result?.sourceVersion;
  const setResult = useWorkbenchLocalState((state) => state.setAi);
  const version = JSON.stringify(
    props.messages
      .filter((message) =>
        matter
          ? matter.messageIds.includes(message.messageId)
          : message.chatId === selected.chatId && message.threadId === selected.threadId,
      )
      .map((message) => [message.id, message.content, message.deleted]),
  );
  const [error, setError] = useState<string | null>(null);
  const busy = useWorkbenchLocalState((state) => state.aiPending[key] ?? false);
  const setPending = useWorkbenchLocalState((state) => state.setAiPending);
  const handoff = useWorkbenchLocalState((state) =>
    matter ? state.handoffs[matter.id] : undefined,
  );
  const continuedHandoff = Boolean(result?.agentId && result.agentId === handoff?.agentId);
  const setHandoff = useWorkbenchLocalState((state) => state.setHandoff);
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [matterSettingsOpen, setMatterSettingsOpen] = useState(false);
  const [handoffSending, setHandoffSending] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const settings = props.conversations.find((chat) => chat.chatId === selected.chatId)?.settings;
  const summaryRouting = effectiveWorkbenchRouting({
    config: props.config,
    conversation: settings,
    matter: matter?.settings,
    task: "summary",
  });
  const aiRouting = effectiveWorkbenchRouting({
    config: props.config,
    conversation: settings,
    matter: matter?.settings,
    task: "ai",
  });
  const projectId = aiRouting.projectId;
  async function refreshSummary() {
    if (!matter) return;
    setSummaryBusy(true);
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
      if (alive.current) setSummaryBusy(false);
    }
  }
  async function sendHandoff() {
    if (!handoff) return;
    const text = handoff.text.trim();
    if (!text) {
      setError("AI 处理结果不能为空。");
      return;
    }
    setHandoffSending(true);
    setError(null);
    try {
      const response = await props.request({
        op: "send",
        accountId: props.accountId,
        chatId: handoff.chatId,
        threadId: handoff.threadId,
        text,
        clientRequestId: handoff.clientRequestId,
      });
      if (response.error) throw new Error(response.error);
      setHandoff(handoff.matterId, { ...handoff, text, receipt: response.receipt });
      if (response.receipt?.state === "sent") props.onRefresh();
      else if (response.receipt?.error) setError(response.receipt.error);
      else setError("发送结果尚未确认，请核对结果");
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (alive.current) setHandoffSending(false);
    }
  }
  async function ai() {
    setPending(key, true);
    setError(null);
    try {
      const continueAgentId = handoff?.agentId;
      const response = await props.request({
        op: "ai",
        accountId: props.accountId,
        chatId: selected.chatId,
        threadId: continueAgentId ? handoff?.threadId : selected.threadId,
        ...(matter ? { matterId: matter.id } : {}),
        kind: "reply",
        prompt: prompt.trim() || undefined,
        ...(continueAgentId ? { agentId: continueAgentId } : {}),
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
    <View testID="workbench-ai-panel" style={[styles.panel, { flex: props.panelFlex }]}>
      <ScrollView contentContainerStyle={styles.content}>
        {matter ? (
          <>
            <View style={styles.sectionCard}>
              <View style={styles.sectionHeader}>
                <Text style={styles.title}>事项总结</Text>
                <Text style={styles.muted}>{summaryStatusLabel(matter.summaryStatus)}</Text>
              </View>
              {matter.summaryUpdatedAt ? (
                <Text style={styles.muted}>
                  更新于 {formatSystemDateTime(Date.parse(matter.summaryUpdatedAt) || 0)}
                </Text>
              ) : null}
              <View style={styles.row}>
                <Button
                  size="sm"
                  variant="outline"
                  leftIcon={RefreshCw}
                  disabled={summaryBusy || busy || matter.summaryStatus === "updating"}
                  onPress={() => void refreshSummary()}
                >
                  {matter.summaryStatus === "updating" ? "总结更新中" : "更新总结"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  leftIcon={Settings2}
                  testID="workbench-matter-settings-toggle"
                  onPress={() => setMatterSettingsOpen((value) => !value)}
                >
                  {matterSettingsOpen ? "收起事项设置" : "事项设置"}
                </Button>
              </View>
              {matterSettingsOpen ? (
                <MatterRoutingEditor
                  key={JSON.stringify([matter.id, matter.settings ?? null])}
                  serverId={props.serverId}
                  matter={matter}
                  request={props.request}
                  onClose={() => setMatterSettingsOpen(false)}
                  onSaved={props.onRefresh}
                />
              ) : null}
              <Text style={styles.muted}>
                总结 Project：
                {summaryRouting.projectId ?? "尚未配置"}（
                {routingSourceLabel(summaryRouting.projectSource)}）· 模型：
                {routingModelLabel(summaryRouting)}
              </Text>
              {matter.summaryError ? (
                <Text accessibilityRole="alert" style={styles.error}>
                  {matter.summaryError}
                </Text>
              ) : null}
              <Text selectable style={styles.text}>
                {matter.summary || summaryPlaceholder(matter)}
              </Text>
            </View>
            <Text style={styles.title}>子事项 · {matter.subMatters.length}</Text>
            {matter.subMatters.length ? (
              matter.subMatters.map((subMatter) => (
                <View
                  key={subMatter.id}
                  style={styles.card}
                  testID={`workbench-submatter-${subMatter.id}`}
                >
                  <View style={styles.row}>
                    {matter.subMatters.length > 1 ? (
                      <Pressable
                        accessibilityRole="checkbox"
                        accessibilityLabel={`选择子事项 ${subMatter.title}`}
                        accessibilityState={{
                          checked: props.checkedSubMatters.includes(subMatter.id),
                        }}
                        onPress={() => props.onToggleSubMatter(subMatter.id)}
                        style={[
                          styles.compactMatterCheck,
                          props.checkedSubMatters.includes(subMatter.id) &&
                            styles.compactMatterCheckActive,
                        ]}
                      >
                        {props.checkedSubMatters.includes(subMatter.id) ? (
                          <Text style={styles.compactMatterCheckText}>✓</Text>
                        ) : null}
                      </Pressable>
                    ) : null}
                    <Text style={styles.title}>
                      {subMatter.title} · {subMatter.status === "done" ? "已完成" : "未完成"}
                    </Text>
                  </View>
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
                          onPress={() => props.onSelectSource(messageId)}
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
        <View style={styles.sectionCard}>
          <Text style={styles.title}>AI 对话</Text>
          {sourceVersion && sourceVersion !== version ? (
            <Text style={styles.muted}>来源已有新消息或内容更新，可重新发送 AI 指令。</Text>
          ) : null}
          <Text style={styles.muted}>
            {matter ? "其他 AI " : ""}Project：{aiRouting.projectId ?? "尚未配置"}（
            {routingSourceLabel(aiRouting.projectSource)}）
          </Text>
          <Text style={styles.muted}>模型：{routingModelLabel(aiRouting)}</Text>
          <Text selectable style={styles.text}>
            {aiResultText(result, continuedHandoff)}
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
          {result?.agentId && !continuedHandoff ? (
            <>
              <Button variant="ghost" onPress={() => props.onOpenAgent(result.agentId!)}>
                打开 AI 会话
              </Button>
              {props.renderAgentOutput?.(result.agentId)}
            </>
          ) : null}
        </View>
        {matter ? (
          <View style={styles.card} testID="workbench-handoff">
            <Text style={styles.title}>指派 AI 处理</Text>
            <Text style={styles.muted}>
              {props.checkedSubMatters.length
                ? `将已选 ${props.checkedSubMatters.length} 个子事项交给 AI 处理，并选择处理结果的发送方式。`
                : "把当前事项交给 AI 处理，并选择处理结果的发送方式。"}
            </Text>
            {matter.subMatters.length > 1 ? (
              <Text style={styles.muted}>
                可勾选上方子事项只处理所选内容；未勾选时处理整个事项。
              </Text>
            ) : null}
            <View style={styles.row}>
              <Button
                size="sm"
                variant={props.handoffMode === "review" ? "secondary" : "ghost"}
                onPress={() => props.onHandoffModeChange("review")}
              >
                审核后发送
              </Button>
              <Button
                size="sm"
                variant={props.handoffMode === "auto" ? "secondary" : "ghost"}
                onPress={() => props.onHandoffModeChange("auto")}
              >
                直接发送
              </Button>
            </View>
            <Button
              variant="outline"
              disabled={
                busy ||
                handoffSending ||
                props.handoffBusyId === matter.id ||
                handoff?.status === "running" ||
                !projectId
              }
              onPress={() => props.onDelegate(matter, props.checkedSubMatters)}
            >
              {props.handoffBusyId === matter.id || handoff?.status === "running"
                ? "AI 处理中…"
                : "指派 AI 处理"}
            </Button>
            {handoff ? (
              <>
                <Text style={styles.muted}>
                  处理结果 · {handoff.sendMode === "auto" ? "直接发送" : "审核后发送"}
                </Text>
                {handoff.assistantBrief ? (
                  <Text
                    style={handoff.assistantBrief.status === "error" ? styles.error : styles.muted}
                  >
                    {assistantBriefText(handoff.assistantBrief)}
                  </Text>
                ) : null}
                {handoff.status === "running" ? (
                  <Text style={styles.muted}>AI 正在处理，可打开 AI 会话查看实时进度。</Text>
                ) : null}
                {handoff.status === "error" ? (
                  <Text accessibilityRole="alert" style={styles.error}>
                    {handoff.error ?? "AI 处理失败，请重新委派。"}
                  </Text>
                ) : null}
                {handoff.status !== "running" && handoff.status !== "error" ? (
                  <>
                    {handoff.sendMode === "review" && handoff.receipt?.state !== "sent" ? (
                      <FormTextInput
                        multiline
                        accessibilityLabel="AI 处理结果"
                        value={handoff.text}
                        onChangeText={(value) =>
                          setHandoff(handoff.matterId, { ...handoff, text: value })
                        }
                      />
                    ) : (
                      <Text selectable style={styles.text}>
                        {handoff.text}
                      </Text>
                    )}
                    {handoff.receipt?.state === "sent" ? (
                      <Text style={styles.muted}>已发送给用户</Text>
                    ) : null}
                    {handoff.receipt?.state === "failed" || handoff.receipt?.state === "unknown" ? (
                      <Text accessibilityRole="alert" style={styles.error}>
                        {handoff.receipt.error ?? "发送结果尚未确认，请先在飞书核对。"}
                      </Text>
                    ) : null}
                    {handoff.sendMode === "review" && handoff.receipt?.state !== "sent" ? (
                      <Button
                        disabled={handoffSending || !handoff.text.trim()}
                        onPress={() => void sendHandoff()}
                      >
                        {handoffSending ? "发送中…" : "审核并发送给用户"}
                      </Button>
                    ) : null}
                  </>
                ) : null}
                {handoff.agentId ? (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() => props.onOpenAgent(handoff.agentId!)}
                    >
                      打开 AI 会话
                    </Button>
                    <Text style={styles.muted}>会话处理结果</Text>
                    {props.renderAgentOutput?.(handoff.agentId)}
                  </>
                ) : null}
              </>
            ) : null}
          </View>
        ) : null}
      </ScrollView>
      <View style={styles.editor}>
        <View style={styles.composerBox}>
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
          {!projectId ? (
            <Text style={styles.muted}>请先配置事项、会话专属或账号默认 Project。</Text>
          ) : null}
          <Button
            style={styles.sendButton}
            leftIcon={Send}
            disabled={!prompt.trim() || busy || !projectId}
            onPress={() => void ai()}
          >
            发送 AI 指令
          </Button>
        </View>
      </View>
    </View>
  );
}
