import { createHash } from "node:crypto";
import type {
  LarkWorkbenchMatter,
  LarkWorkbenchMeeting,
  LarkWorkbenchMeetingItem,
  LarkWorkbenchMessage,
  LarkWorkbenchMeetingStatus,
} from "@getpaseo/protocol/channel/lark/workbench-types";

export const MEETING_DEFAULT_DURATION_MS = 60 * 60 * 1000;

export interface StoredMeetingState {
  completed: boolean;
  completedAt?: string | null;
}

export function meetingStateKey(accountId: string, meetingId: string): string {
  return JSON.stringify([accountId, meetingId]);
}

function meetingItemId(accountId: string, groupKey: string): string {
  return createHash("sha256")
    .update(JSON.stringify(["meeting", accountId, groupKey]))
    .digest("hex");
}

interface MeetingMeta {
  title: string;
  url?: string;
  minutesUrl?: string;
  startTime?: number;
  endTime?: number;
  organizerId?: string;
  meetingId?: string;
  cancelled: boolean;
  hasMinutes: boolean;
  accountVersion: number;
}

function collectMeetingMeta(messages: readonly LarkWorkbenchMessage[]): MeetingMeta {
  const meta: MeetingMeta = {
    title: "",
    cancelled: false,
    hasMinutes: false,
    accountVersion: 1,
  };
  for (const message of messages) {
    const meeting = message.meeting!;
    meta.accountVersion = Math.max(meta.accountVersion, message.accountVersion);
    if (meeting.title?.trim()) meta.title = meeting.title.trim();
    if (meeting.meetingId) meta.meetingId = meeting.meetingId;
    if (meeting.startTime !== undefined) meta.startTime = meeting.startTime;
    if (meeting.endTime !== undefined) meta.endTime = meeting.endTime;
    if (meeting.organizerId) meta.organizerId = meeting.organizerId;
    if (meeting.kind === "minutes" || meeting.url?.includes("/minutes/")) {
      meta.hasMinutes = true;
      if (meeting.url) meta.minutesUrl = meeting.url;
      continue;
    }
    if (meeting.url) meta.url = meeting.url;
    if (meeting.kind === "invite" || meeting.kind === "update") {
      meta.cancelled = meeting.cancelled === true;
    }
  }
  return meta;
}

function findMeetingMatter(input: {
  accountId: string;
  sourceChatId: string;
  chatIds: ReadonlySet<string>;
  matters: readonly LarkWorkbenchMatter[];
}): LarkWorkbenchMatter | undefined {
  const sameChat = input.matters.find(
    (entry) => entry.accountId === input.accountId && entry.chatId === input.sourceChatId,
  );
  if (sameChat) return sameChat;
  return input.matters.find(
    (entry) => entry.accountId === input.accountId && input.chatIds.has(entry.chatId),
  );
}

function findMeetingSource(messages: readonly LarkWorkbenchMessage[]): LarkWorkbenchMessage {
  return (
    messages.find(
      (message) => message.meeting?.kind === "invite" || message.meeting?.kind === "update",
    ) ?? messages[0]!
  );
}

function resolveMeetingSummary(matter?: LarkWorkbenchMatter) {
  const summaryStatus = matter?.summaryStatus ?? "pending";
  const subMatters = matter?.subMatters ?? [];
  const noMatters = Boolean(matter && summaryStatus === "ready" && subMatters.length === 0);
  return { summaryStatus, subMatters, noMatters };
}

function resolveMeetingTitle(meta: MeetingMeta): string {
  if (meta.title) return meta.title;
  if (meta.url) return meta.url;
  return meta.minutesUrl ?? "未命名会议";
}

function resolveMeetingStatus(input: {
  hasMinutes: boolean;
  startTime?: number;
  endTime?: number;
  matterCompleted: boolean;
  now: number;
}): LarkWorkbenchMeetingStatus {
  if (input.hasMinutes) return "completed";
  if (input.endTime !== undefined) return input.endTime <= input.now ? "completed" : "upcoming";
  if (input.startTime !== undefined) {
    if (input.startTime > input.now) return "upcoming";
    return input.now < input.startTime + MEETING_DEFAULT_DURATION_MS ? "ongoing" : "completed";
  }
  return input.matterCompleted ? "completed" : "upcoming";
}

function resolveMeetingCompletion(input: {
  stored?: StoredMeetingState;
  autoCompleteEmptyMeetings: boolean;
  noMatters: boolean;
  summaryUpdatedAt?: string | null;
}): { completed: boolean; completedAt: string | null; autoCompleted: boolean } {
  if (input.stored) {
    return {
      completed: input.stored.completed,
      completedAt: input.stored.completedAt ?? null,
      autoCompleted: false,
    };
  }
  const completed = input.autoCompleteEmptyMeetings && input.noMatters;
  return {
    completed,
    completedAt: completed ? (input.summaryUpdatedAt ?? null) : null,
    autoCompleted: completed,
  };
}

function buildMeetingItem(input: {
  accountId: string;
  groupKey: string;
  messages: readonly LarkWorkbenchMessage[];
  matters: readonly LarkWorkbenchMatter[];
  meetingStates: Readonly<Record<string, StoredMeetingState>>;
  autoCompleteEmptyMeetings: boolean;
  now: number;
}): LarkWorkbenchMeetingItem | undefined {
  const sorted = input.messages
    .slice()
    .sort((a, b) => a.createTime - b.createTime || a.id.localeCompare(b.id));
  const meta = collectMeetingMeta(sorted);
  if (meta.cancelled) return undefined;
  const source = findMeetingSource(sorted);
  const matter = findMeetingMatter({
    accountId: input.accountId,
    sourceChatId: source.chatId,
    chatIds: new Set(sorted.map((message) => message.chatId)),
    matters: input.matters,
  });
  const { summaryStatus, subMatters, noMatters } = resolveMeetingSummary(matter);
  const id = meetingItemId(input.accountId, input.groupKey);
  const stored = input.meetingStates[meetingStateKey(input.accountId, id)];
  const status = resolveMeetingStatus({
    hasMinutes: meta.hasMinutes,
    startTime: meta.startTime,
    endTime: meta.endTime,
    matterCompleted: matter?.completed === true,
    now: input.now,
  });
  const completion = resolveMeetingCompletion({
    stored,
    autoCompleteEmptyMeetings: input.autoCompleteEmptyMeetings,
    noMatters,
    summaryUpdatedAt: matter?.summaryUpdatedAt,
  });
  return {
    id,
    accountId: input.accountId,
    accountVersion: meta.accountVersion,
    meetingId: meta.meetingId,
    title: resolveMeetingTitle(meta),
    url: meta.url,
    startTime: meta.startTime,
    endTime: meta.endTime,
    organizerId: meta.organizerId,
    status,
    minutesUrl: meta.minutesUrl,
    hasMinutes: meta.hasMinutes,
    chatId: source.chatId,
    chatName: source.chatName ?? matter?.chatName,
    matterId: matter?.id,
    messageIds: sorted.map((message) => message.messageId),
    lastMessageAt: sorted.at(-1)?.createTime ?? 0,
    summary: matter?.summary ?? "",
    summaryStatus,
    summaryError: matter?.summaryError ?? null,
    summaryUpdatedAt: matter?.summaryUpdatedAt ?? null,
    subMatters,
    noMatters,
    completed: completion.completed,
    completedAt: completion.completedAt,
    autoCompleted: completion.autoCompleted,
  };
}

function meetingGroupKey(
  meeting: LarkWorkbenchMeeting,
  titleToIdGroup: ReadonlyMap<string, string>,
): string | undefined {
  if (meeting.meetingId) return `id:${meeting.meetingId}`;
  const title = meeting.title?.trim().toLocaleLowerCase();
  if (title) return titleToIdGroup.get(title) ?? `title:${title}`;
  return meeting.url ? `url:${meeting.url}` : undefined;
}

export function buildWorkbenchMeetings(input: {
  accountId: string;
  messages: readonly LarkWorkbenchMessage[];
  matters: readonly LarkWorkbenchMatter[];
  meetingStates?: Readonly<Record<string, StoredMeetingState>>;
  autoCompleteEmptyMeetings?: boolean;
  now?: number;
}): LarkWorkbenchMeetingItem[] {
  const groups = new Map<string, LarkWorkbenchMessage[]>();
  const titleToIdGroup = new Map<string, string>();
  const accountMessages = input.messages.filter(
    (message) => message.accountId === input.accountId && message.meeting,
  );
  for (const message of accountMessages) {
    const meeting = message.meeting!;
    if (!meeting.meetingId) continue;
    const title = meeting.title?.trim().toLocaleLowerCase();
    if (title) titleToIdGroup.set(title, `id:${meeting.meetingId}`);
  }
  for (const message of accountMessages) {
    const key = meetingGroupKey(message.meeting!, titleToIdGroup);
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(message);
    else groups.set(key, [message]);
  }
  const now = input.now ?? Date.now();
  const meetings: LarkWorkbenchMeetingItem[] = [];
  for (const [groupKey, messages] of groups) {
    const meeting = buildMeetingItem({
      accountId: input.accountId,
      groupKey,
      messages,
      matters: input.matters,
      meetingStates: input.meetingStates ?? {},
      autoCompleteEmptyMeetings: input.autoCompleteEmptyMeetings === true,
      now,
    });
    if (meeting) meetings.push(meeting);
  }
  return meetings.sort((a, b) => {
    const aUpcoming = a.status !== "completed" ? 0 : 1;
    const bUpcoming = b.status !== "completed" ? 0 : 1;
    if (aUpcoming !== bUpcoming) return aUpcoming - bUpcoming;
    if (aUpcoming === 0) {
      const aTime = a.startTime ?? Number.MAX_SAFE_INTEGER;
      const bTime = b.startTime ?? Number.MAX_SAFE_INTEGER;
      if (aTime !== bTime) return aTime - bTime;
    }
    return b.lastMessageAt - a.lastMessageAt || a.id.localeCompare(b.id);
  });
}

export function meetingMatchesSearch(meeting: LarkWorkbenchMeetingItem, search: string): boolean {
  const needle = search.trim().toLocaleLowerCase();
  if (!needle) return true;
  return [
    meeting.title,
    meeting.chatName,
    meeting.summary,
    ...meeting.subMatters.flatMap((subMatter) => [subMatter.title, subMatter.summary]),
  ].some((text) => text?.toLocaleLowerCase().includes(needle));
}
