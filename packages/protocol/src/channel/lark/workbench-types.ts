export type LarkWorkbenchCategory =
  | "private"
  | "mention"
  | "meeting"
  | "watched_group"
  | "watched_user";

export type LarkWorkbenchFilter = "all" | "messages" | "bot_private" | LarkWorkbenchCategory;

export interface LarkWorkbenchConfig {
  accountId: string;
  enabled: boolean;
  defaultProjectId?: string | null;
  defaultProvider?: string | null;
  defaultModel?: string | null;
  defaultModelScenarioId?: string | null;
  summaryProjectId?: string | null;
  summaryProvider?: string | null;
  summaryModel?: string | null;
  summaryModelScenarioId?: string | null;
  matterSummaryBackground?: boolean;
  watchedChatIds?: string[];
  contactChatIds?: string[];
  contactUserIds?: string[];
  contactBotIds?: string[];
  excludedWatchedChatIds?: string[];
  ignoredChatIds?: string[];
  ignoredBotIds?: string[];
  watchedUserIds?: string[];
  watchedBotIds?: string[];
  blockedChatIds?: string[];
  blockedBotIds?: string[];
  watchedGroupRule?: { userIds: string[]; maxMemberCount: number | null };
  mentionAllRule?: { senderIds: string[]; maxMemberCount: number | null };
  autoCompleteEmptyMeetings?: boolean;
  assistantEnabled?: boolean;
  assistantId?: string | null;
}

export interface LarkWorkbenchConversationSettings {
  projectId?: string | null;
  provider?: string | null;
  model?: string | null;
  modelScenarioId?: string | null;
  summaryProjectId?: string | null;
  summaryProvider?: string | null;
  summaryModel?: string | null;
  summaryModelScenarioId?: string | null;
  substituteModeId?: string | null;
  substitute?: {
    enabled: boolean;
    sendMode?: "review" | "auto";
    customPrompt?: string;
  };
}

export interface LarkWorkbenchConversation {
  accountId: string;
  chatId: string;
  chatType: "private" | "group";
  name: string;
  avatarUrl?: string;
  counterpartId?: string;
  updatedAt?: number;
  settings?: LarkWorkbenchConversationSettings;
  memberCount?: number;
  memberIds?: string[];
  membersComplete?: boolean;
  directoryError?: string | null;
}

export interface LarkWorkbenchMeeting {
  kind: "invite" | "update" | "minutes";
  meetingId?: string;
  title?: string;
  url?: string;
  startTime?: number;
  endTime?: number;
  organizerId?: string;
  cancelled?: boolean;
  metadata?: Record<string, unknown>;
}

export type LarkWorkbenchSummaryStatus =
  | "pending"
  | "updating"
  | "ready"
  | "error"
  | "unconfigured";

export interface LarkWorkbenchSubMatter {
  id: string;
  title: string;
  summary: string;
  status: "open" | "done";
  messageIds: string[];
  updatedAt: string;
}

export type LarkWorkbenchMeetingStatus = "upcoming" | "ongoing" | "completed";

export interface LarkWorkbenchMeetingItem {
  id: string;
  accountId: string;
  accountVersion: number;
  meetingId?: string;
  title: string;
  url?: string;
  startTime?: number;
  endTime?: number;
  organizerId?: string;
  status: LarkWorkbenchMeetingStatus;
  minutesUrl?: string;
  hasMinutes: boolean;
  chatId?: string;
  chatName?: string;
  matterId?: string;
  messageIds: string[];
  lastMessageAt: number;
  summary: string;
  summaryStatus: LarkWorkbenchSummaryStatus;
  summaryError?: string | null;
  summaryUpdatedAt?: string | null;
  subMatters: LarkWorkbenchSubMatter[];
  noMatters: boolean;
  completed: boolean;
  completedAt?: string | null;
  autoCompleted: boolean;
}

export interface LarkWorkbenchMatterSettings {
  projectId?: string | null;
  provider?: string | null;
  model?: string | null;
  modelScenarioId?: string | null;
  summaryProjectId?: string | null;
  summaryProvider?: string | null;
  summaryModel?: string | null;
  summaryModelScenarioId?: string | null;
}

export interface LarkWorkbenchMatter {
  id: string;
  accountId: string;
  accountVersion: number;
  chatId: string;
  chatType: "private" | "group";
  chatName?: string;
  categories: LarkWorkbenchCategory[];
  messageIds: string[];
  messageCount: number;
  senderIds: string[];
  preview: string;
  previewSenderId?: string;
  previewSenderName?: string;
  firstMessageAt: number;
  lastMessageAt: number;
  completed: boolean;
  completedAt?: string | null;
  summary: string;
  summaryStatus: LarkWorkbenchSummaryStatus;
  summaryError?: string | null;
  summaryUpdatedAt?: string | null;
  summarySourceMessageIds: string[];
  summaryContextDigests?: Record<string, string>;
  summaryRevision: number;
  sourceDigest?: string;
  subMatters: LarkWorkbenchSubMatter[];
  settings?: LarkWorkbenchMatterSettings;
}

export interface LarkWorkbenchImage {
  key: string;
  url?: string;
}

export interface LarkWorkbenchSendImage {
  fileName?: string;
  mimeType?: string;
  dataBase64: string;
}

export interface LarkWorkbenchResource {
  mimeType: string;
  dataBase64: string;
}

export interface LarkWorkbenchMessage {
  id: string;
  accountId: string;
  accountVersion: number;
  messageId: string;
  chatId: string;
  chatType: "private" | "group";
  chatName?: string;
  threadId?: string;
  rootId?: string;
  senderId: string;
  senderName?: string;
  senderAvatarUrl?: string;
  senderType?: "human" | "bot" | "unknown";
  content: string;
  images?: LarkWorkbenchImage[];
  raw?: Record<string, unknown>;
  createTime: number;
  position?: number;
  outbound: boolean;
  source: "realtime" | "history" | "outbound";
  categories: LarkWorkbenchCategory[];
  meeting?: LarkWorkbenchMeeting;
  completed: boolean;
  completedAt?: string | null;
  deleted?: boolean;
  edited?: boolean;
}

/** Category counts refer to pending matters; messages includes all stored messages. */
export type LarkWorkbenchCounts = Record<LarkWorkbenchFilter, number> & {
  completed: number;
  summarized?: number;
};

export interface LarkWorkbenchSourceScope {
  accountId: string;
  chatId: string;
  threadId?: string;
  messageIds: string[];
}

export interface LarkWorkbenchSyncStatus {
  accountId: string;
  chatId?: string;
  threadId?: string;
  state: "idle" | "syncing" | "partial" | "complete" | "error";
  since?: number;
  until?: number;
  cursor?: string | null;
  hasMore?: boolean;
  coverage?: "cached" | "seven_days" | "range";
  updatedAt?: string;
  error?: string | null;
}

export interface LarkWorkbenchSendReceipt {
  accountId: string;
  chatId: string;
  threadId?: string;
  clientRequestId: string;
  state: "sending" | "sent" | "failed" | "unknown";
  messageId?: string | null;
  error?: string | null;
}

export interface LarkWorkbenchAssistantDigestItem {
  id: string;
  title: string;
  detail: string;
  sourceMessageIds: string[];
  sourceMatterIds: string[];
  chatId?: string;
  chatName?: string;
  suggestedAction?: string;
}

export interface LarkWorkbenchAssistantDigest {
  accountId: string;
  generatedAt: string;
  summary: string;
  items: LarkWorkbenchAssistantDigestItem[];
  sourceMessageCount: number;
  truncated: boolean;
}

export interface LarkWorkbenchAssistantStatus {
  enabled: boolean;
  assistantId?: string;
  agentId?: string;
  organizing?: boolean;
  organizeError?: string | null;
  digest?: LarkWorkbenchAssistantDigest;
}

export interface LarkWorkbenchAssistantBrief {
  status: "used" | "skipped" | "error";
  summary?: string;
  relatedMessageIds?: string[];
  relatedMatterIds?: string[];
  notes?: string;
  error?: string;
}

export interface LarkWorkbenchHandoff {
  matterId: string;
  chatId: string;
  threadId?: string;
  agentId?: string;
  text: string;
  sendMode: "review" | "auto";
  clientRequestId: string;
  status?: "running" | "ready" | "error";
  error?: string | null;
  assistantBrief?: LarkWorkbenchAssistantBrief;
}

export type LarkWorkbenchAction =
  | { op: "list"; accountId?: string }
  | { op: "profile"; accountId: string; userId: string }
  | {
      op: "configure";
      accountId: string;
      config: Partial<Omit<LarkWorkbenchConfig, "accountId">>;
    }
  | {
      op: "messages";
      accountId: string;
      filter?: LarkWorkbenchFilter;
      chatId?: string;
      threadId?: string;
      messageIds?: string[];
      completed?: boolean;
      search?: string;
      cursor?: string;
      limit?: number;
    }
  | {
      op: "matters";
      accountId: string;
      filter?: LarkWorkbenchFilter;
      completed?: boolean;
      search?: string;
      summarized?: boolean;
      cursor?: string;
      limit?: number;
    }
  | {
      op: "complete_matter";
      accountId: string;
      matterIds: string[];
      completed: boolean;
    }
  | {
      op: "meetings";
      accountId: string;
      status?: "upcoming" | "completed";
      completed?: boolean;
      search?: string;
      cursor?: string;
      limit?: number;
    }
  | {
      op: "complete_meeting";
      accountId: string;
      meetingIds: string[];
      completed: boolean;
    }
  | { op: "refresh_matter"; accountId: string; matterId: string }
  | {
      op: "context";
      accountId: string;
      chatId: string;
      messageId: string;
      direction: "older" | "newer";
      limit?: number;
    }
  | {
      op: "sync";
      accountId: string;
      chatId?: string;
      threadId?: string;
      cursor?: string;
      before?: number;
      limit?: number;
    }
  | { op: "complete"; accountId: string; messageIds: string[]; completed: boolean }
  | {
      op: "send";
      accountId: string;
      chatId: string;
      threadId?: string;
      text?: string;
      mentions?: string[];
      images?: LarkWorkbenchSendImage[];
      clientRequestId: string;
    }
  | { op: "image"; accountId: string; messageId: string; key: string }
  | {
      op: "conversation";
      accountId: string;
      chatId: string;
      settings: LarkWorkbenchConversationSettings;
    }
  | {
      op: "ai";
      accountId: string;
      chatId: string;
      threadId?: string;
      matterId?: string;
      prompt?: string;
      kind: "summary" | "reply";
      agentId?: string;
    }
  | {
      op: "handle_matter";
      accountId: string;
      matterId: string;
      subMatterIds?: string[];
      sendMode: "review" | "auto";
      prompt?: string;
      detach?: boolean;
    }
  | { op: "handoff"; accountId: string; matterId: string }
  | {
      op: "matter_settings";
      accountId: string;
      matterId: string;
      settings: LarkWorkbenchMatterSettings;
    }
  | {
      op: "assistant";
      accountId: string;
      action: "status" | "chat" | "organize";
      prompt?: string;
    };

export interface LarkWorkbenchResponse {
  requestId: string;
  configs?: LarkWorkbenchConfig[];
  messages?: LarkWorkbenchMessage[];
  matters?: LarkWorkbenchMatter[];
  meetings?: LarkWorkbenchMeetingItem[];
  counts?: LarkWorkbenchCounts;
  conversations?: LarkWorkbenchConversation[];
  profile?: LarkWorkbenchProfile;
  profiles?: LarkWorkbenchProfile[];
  contacts?: LarkWorkbenchContact[];
  followedMatters?: LarkWorkbenchMatter[];
  followedMessages?: LarkWorkbenchMessage[];
  sync?: LarkWorkbenchSyncStatus;
  cursor?: string | null;
  hasMore?: boolean;
  agentId?: string;
  summary?: string;
  sourceScope?: LarkWorkbenchSourceScope;
  resource?: LarkWorkbenchResource;
  handoff?: LarkWorkbenchHandoff;
  receipt?: LarkWorkbenchSendReceipt;
  tasks?: LarkWorkbenchTask[];
  assistantStatus?: LarkWorkbenchAssistantStatus;
  assistantDigest?: LarkWorkbenchAssistantDigest;
  assistantBrief?: LarkWorkbenchAssistantBrief;
  error: string | null;
}

export type LarkWorkbenchContactKind = "person" | "group" | "bot";

export interface LarkWorkbenchContact {
  accountId: string;
  kind: LarkWorkbenchContactKind;
  id: string;
  name: string;
  avatarUrl?: string;
  chatId?: string;
  followed: boolean;
  blocked: boolean;
}

export interface LarkWorkbenchProfile {
  accountId: string;
  userId: string;
  name: string;
  avatarUrl?: string;
  email?: string;
  departmentNames?: string[];
  departmentError?: string | null;
  error?: string | null;
}

export interface LarkWorkbenchTask {
  id: string;
  kind: "substitute" | "group";
  accountId: string;
  chatId: string;
  messageId: string;
  configurationId: string;
  agentId?: string | null;
  status: string;
  error?: string | null;
}
