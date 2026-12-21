import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type {
  LarkWorkbenchAction,
  LarkWorkbenchAssistantDigest,
  LarkWorkbenchConfig,
  LarkWorkbenchConversation,
  LarkWorkbenchCounts,
  LarkWorkbenchMatter,
  LarkWorkbenchMatterSettings,
  LarkWorkbenchMeetingItem,
  LarkWorkbenchMessage,
  LarkWorkbenchMeeting,
  LarkWorkbenchProfile,
  LarkWorkbenchSendReceipt,
  LarkWorkbenchSyncStatus,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import {
  LarkWorkbenchAssistantDigestSchema,
  LarkWorkbenchConfigSchema,
  LarkWorkbenchConversationSchema,
  LarkWorkbenchMatterSchema,
  LarkWorkbenchMessageSchema,
  LarkWorkbenchProfileSchema,
} from "@getpaseo/protocol/channel/lark/workbench";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import { writePrivateFileAtomic } from "../../private-files.js";
import {
  evaluateWorkbenchGroupRules,
  isIgnoredWorkbenchMessage,
  workbenchSenderType,
} from "./lark-workbench-rules.js";
import { personalCommandResources } from "./lark-user-command-source.js";
import {
  isBlockedWorkbenchMatter,
  isBlockedWorkbenchMessage,
  isFollowedWorkbenchMatter,
  isFollowedWorkbenchMessage,
  type WorkbenchProfileSummary,
} from "./lark-workbench-contacts.js";
import {
  buildChatMatter,
  rebuildMattersFromMessages,
  syncMatterCompletion,
} from "./lark-workbench-matters.js";
import {
  buildWorkbenchMeetings,
  meetingMatchesSearch,
  meetingStateKey,
  type StoredMeetingState,
} from "./lark-workbench-meetings.js";

interface Snapshot {
  configs: LarkWorkbenchConfig[];
  messages: LarkWorkbenchMessage[];
  matters: LarkWorkbenchMatter[];
  mattersVersion: number;
  conversations: LarkWorkbenchConversation[];
  sync: LarkWorkbenchSyncStatus[];
  receipts: Array<LarkWorkbenchSendReceipt & { text: string }>;
  bindings: Record<string, string>;
  profiles: StoredWorkbenchProfile[];
  meetingStates: Record<string, StoredMeetingState>;
  assistantDigests: Record<string, LarkWorkbenchAssistantDigest>;
}
export interface StoredWorkbenchProfile {
  profile: LarkWorkbenchProfile;
  accountVersion: number;
  expires: number;
  detailExpires?: number;
  chatterType?: number;
}
export function mergeWorkbenchProfileBasics(
  previous: LarkWorkbenchProfile | undefined,
  profile: LarkWorkbenchProfile,
): LarkWorkbenchProfile {
  return {
    ...profile,
    name: profile.name.trim() ? profile.name : (previous?.name ?? ""),
    avatarUrl: profile.avatarUrl?.trim() ? profile.avatarUrl : previous?.avatarUrl,
    email: profile.email?.trim() ? profile.email : previous?.email,
  };
}
const empty = (): Snapshot => ({
  configs: [],
  messages: [],
  matters: [],
  mattersVersion: 2,
  conversations: [],
  sync: [],
  receipts: [],
  bindings: {},
  profiles: [],
  meetingStates: {},
  assistantDigests: {},
});
const millis = (n: number) => (n > 0 && n < 1e12 ? n * 1000 : n);
// Stored messages keep only the source metadata the workbench reads. Rich-text/card payloads
// duplicate the extracted content and made the snapshot hundreds of MB per account.
const storedRawKeys = [
  "type",
  "fromType",
  "status",
  "isDeleted",
  "senderChatterType",
  "senderName",
  "senderAvatarUrl",
  "cardId",
  "cardStreaming",
  "threadId",
  "meeting",
  "meetingInfo",
  "meeting_info",
] as const;
function compactStoredRaw(raw: Record<string, unknown>): Record<string, unknown> {
  const compact: Record<string, unknown> = {};
  for (const key of storedRawKeys) if (raw[key] !== undefined) compact[key] = raw[key];
  return compact;
}
export interface LarkWorkbenchIngestInput {
  accountId: string;
  accountVersion: number;
  userId: string;
  source: LarkWorkbenchMessage["source"];
  message: LarkIncomingMessage;
}
export interface LarkWorkbenchIngestEntry {
  conversation?: LarkWorkbenchConversation;
  input?: LarkWorkbenchIngestInput;
}

// Persisted JSON drops undefined-valued fields, so a reopened snapshot and a freshly built
// record differ in own-property presence even when nothing observable changed.
function stripUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripUndefined);
  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) result[key] = stripUndefined(entry);
    }
    return result;
  }
  return value;
}

function isSameStoredValue(left: unknown, right: unknown): boolean {
  return isDeepStrictEqual(stripUndefined(left), stripUndefined(right));
}

function meeting(raw: Record<string, unknown>): LarkWorkbenchMeeting | undefined {
  const structured = raw.meeting ?? raw.meetingInfo ?? raw.meeting_info;
  if (structured && typeof structured === "object") {
    const value = structured as Record<string, unknown>;
    const kind = value.kind ?? value.action;
    if (kind === "invite" || kind === "update" || kind === "minutes")
      return {
        kind,
        meetingId: typeof value.meetingId === "string" ? value.meetingId : undefined,
        title: typeof value.title === "string" ? value.title : undefined,
        url: typeof value.url === "string" ? value.url : undefined,
        startTime: typeof value.startTime === "number" ? millis(value.startTime) : undefined,
        endTime: typeof value.endTime === "number" ? millis(value.endTime) : undefined,
        cancelled: value.cancelled === true,
        metadata: value,
      };
  }
  // Only platform meeting/minutes URLs count; arbitrary meeting vocabulary never does.
  const encoded = JSON.stringify(raw);
  const match = encoded.match(
    /https:\/\/(?:[a-z0-9-]+\.)?(?:feishu\.cn|larksuite\.com)\/(?:minutes|vc\/meeting)\/[a-zA-Z0-9_-]+/u,
  );
  if (match) return { kind: match[0].includes("/minutes/") ? "minutes" : "invite", url: match[0] };
  return undefined;
}

export class LarkWorkbenchStore {
  readonly filePath: string;
  private readonly messagesPath: string;
  private readonly mattersPath: string;
  private state = empty();
  private tail: Promise<unknown> = Promise.resolve();
  constructor(home: string) {
    this.filePath = path.join(home, "channels", "lark-workbench.json");
    this.messagesPath = path.join(home, "channels", "lark-workbench-messages.ndjson");
    this.mattersPath = path.join(home, "channels", "lark-workbench-matters.ndjson");
  }
  private messageKey(message: Pick<LarkWorkbenchMessage, "accountId" | "messageId">) {
    return `${message.accountId}\u0000${message.messageId}`;
  }
  private matterKey(matter: Pick<LarkWorkbenchMatter, "accountId" | "chatId">) {
    return `${matter.accountId}\u0000${matter.chatId}`;
  }
  private async readMattersJournal(): Promise<LarkWorkbenchMatter[]> {
    let text: string;
    try {
      text = await readFile(this.mattersPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const matters = new Map<string, LarkWorkbenchMatter>();
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const matter = LarkWorkbenchMatterSchema.parse(JSON.parse(line));
        const key = this.matterKey(matter);
        matters.delete(key);
        matters.set(key, matter);
      } catch {
        continue;
      }
    }
    return [...matters.values()];
  }
  private async writeMattersJournal(matters: LarkWorkbenchMatter[]) {
    await mkdir(path.dirname(this.mattersPath), { recursive: true, mode: 0o700 });
    const lines = matters.map((matter) => JSON.stringify(matter)).join("\n");
    await writePrivateFileAtomic(this.mattersPath, lines ? `${lines}\n` : "");
  }
  private async appendMatters(matters: LarkWorkbenchMatter[]) {
    await mkdir(path.dirname(this.mattersPath), { recursive: true, mode: 0o700 });
    const lines = matters.map((matter) => JSON.stringify(matter)).join("\n");
    await appendFile(this.mattersPath, `${lines}\n`, { mode: 0o600 });
  }
  private async readJournal(): Promise<LarkWorkbenchMessage[]> {
    let text: string;
    try {
      text = await readFile(this.messagesPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const messages = new Map<string, LarkWorkbenchMessage>();
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      // A crash may leave a partial trailing line; that write was never acknowledged.
      try {
        const message = LarkWorkbenchMessageSchema.parse(JSON.parse(line));
        const key = this.messageKey(message);
        messages.delete(key);
        messages.set(key, message);
      } catch {
        continue;
      }
    }
    return [...messages.values()];
  }
  private async persistMain(state: Snapshot) {
    // Messages live in an append-only journal; keeping them out of the main snapshot avoids
    // rewriting tens or hundreds of MB every time one message arrives.
    await writePrivateFileAtomic(this.filePath, JSON.stringify({ ...state, messages: [] }));
  }
  private async appendMessages(messages: LarkWorkbenchMessage[]) {
    await mkdir(path.dirname(this.messagesPath), { recursive: true, mode: 0o700 });
    const lines = messages.map((message) => JSON.stringify(message)).join("\n");
    await appendFile(this.messagesPath, `${lines}\n`, { mode: 0o600 });
  }
  async initialize() {
    let legacyMessages: LarkWorkbenchMessage[] = [];
    let parsedMattersPresent = false;
    try {
      const value = JSON.parse(await readFile(this.filePath, "utf8"));
      const validated = z
        .object({
          configs: z.array(LarkWorkbenchConfigSchema),
          messages: z.array(LarkWorkbenchMessageSchema),
          matters: z.array(LarkWorkbenchMatterSchema).optional(),
          mattersVersion: z.number().int().optional(),
          conversations: z.array(LarkWorkbenchConversationSchema),
          profiles: z
            .array(
              z.object({
                profile: LarkWorkbenchProfileSchema,
                accountVersion: z.number().int().positive(),
                expires: z.number(),
                detailExpires: z.number().optional(),
                chatterType: z.number().int().optional(),
              }),
            )
            .default([]),
          meetingStates: z
            .record(
              z.string(),
              z.object({
                completed: z.boolean(),
                completedAt: z.string().nullable().optional(),
              }),
            )
            .default({}),
          assistantDigests: z.record(z.string(), LarkWorkbenchAssistantDigestSchema).default({}),
        })
        .parse(value);
      parsedMattersPresent = validated.matters !== undefined;
      this.state = {
        ...empty(),
        ...value,
        ...validated,
        messages: [],
        matters: validated.matters ?? [],
        mattersVersion: validated.mattersVersion ?? 0,
      };
      legacyMessages = validated.messages;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const journalMessages = await this.readJournal();
    if (legacyMessages.length > 0) {
      // One-time migration: move embedded messages into the append-only journal, stripping
      // rich payloads that the workbench never reads.
      const merged = new Map<string, LarkWorkbenchMessage>();
      for (const message of legacyMessages) {
        const raw = message.raw ? compactStoredRaw(message.raw) : undefined;
        const compacted =
          raw && !isDeepStrictEqual(raw, message.raw) ? { ...message, raw } : message;
        merged.set(this.messageKey(compacted), compacted);
      }
      for (const message of journalMessages) {
        const key = this.messageKey(message);
        merged.delete(key);
        merged.set(key, message);
      }
      const all = [...merged.values()];
      await mkdir(path.dirname(this.messagesPath), { recursive: true, mode: 0o700 });
      const lines = all.map((message) => JSON.stringify(message)).join("\n");
      await writePrivateFileAtomic(this.messagesPath, `${lines}\n`);
      await this.persistMain({ ...this.state, messages: [] });
      this.state.messages = all;
    } else {
      this.state.messages = journalMessages;
    }
    let needsMatterMigration = false;
    if (this.state.mattersVersion !== 2 || !parsedMattersPresent) {
      if (this.state.mattersVersion !== 2 || this.state.messages.length > 0) {
        needsMatterMigration = this.state.mattersVersion !== 2;
        const rebuilt = rebuildMattersFromMessages(this.state.messages, this.state.matters);
        this.state = { ...this.state, matters: rebuilt, mattersVersion: 2 };
        await this.writeMattersJournal(rebuilt);
      }
    } else {
      const journalMatters = await this.readMattersJournal();
      if (journalMatters.length) {
        const byChat = new Map(
          this.state.matters.map((matter) => [this.matterKey(matter), matter]),
        );
        for (const matter of journalMatters) {
          const key = this.matterKey(matter);
          byChat.delete(key);
          byChat.set(key, matter);
        }
        this.state = { ...this.state, matters: [...byChat.values()] };
      }
    }
    // Reset interrupted sends and stale sync state on startup.
    await this.apply((state) => {
      let changed = needsMatterMigration;
      state.sync = state.sync.map((status) => {
        if (status.state !== "syncing") return status;
        changed = true;
        return { ...status, state: "error", error: "上次同步中断，请重新同步。" };
      });
      state.receipts = state.receipts.map((receipt) => {
        if (receipt.state !== "sending") return receipt;
        changed = true;
        return {
          ...receipt,
          state: "unknown",
          error: "发送已中断、结果未知，请先在飞书核对，不会自动重发。",
        };
      });
      return { result: undefined, changed };
    });
  }
  private async apply<T>(
    fn: (state: Snapshot) => {
      result: T;
      changed: boolean;
      messages?: LarkWorkbenchMessage[];
      matters?: LarkWorkbenchMatter[];
    },
  ): Promise<T> {
    const task = this.tail.then(async () => {
      // Shallow copy: the snapshot holds hundreds of MB of raw messages; cloning it on every
      // mutation made one incoming message cost seconds of CPU. Mutations replace fields/arrays
      // instead of mutating nested objects in place.
      const next = { ...this.state };
      // oxlint-disable-next-line promise/no-callback-in-promise -- This synchronous transaction callback runs inside the serialized write queue.
      const { result, changed, messages, matters } = fn(next);
      if (messages?.length) {
        // oxlint-disable-next-line promise/no-callback-in-promise -- appendFile returns a Promise; it is not a callback API.
        await this.appendMessages(messages);
      }
      if (matters?.length) {
        // oxlint-disable-next-line promise/no-callback-in-promise -- appendFile returns a Promise; it is not a callback API.
        await this.appendMatters(matters);
      }
      if (changed) {
        // oxlint-disable-next-line promise/no-callback-in-promise -- The atomic write returns a Promise; it is not a callback API.
        await this.persistMain(next);
      }
      if (changed || messages?.length || matters?.length) this.state = next;
      return structuredClone(result);
    });
    this.tail = task.catch(() => undefined);
    return task;
  }
  private mutate<T>(fn: (state: Snapshot) => T): Promise<T> {
    return this.apply((state) => ({ result: fn(state), changed: true }));
  }
  config(accountId: string) {
    return structuredClone(
      this.state.configs.find((c) => c.accountId === accountId) ?? { accountId, enabled: false },
    );
  }
  private accountConfig(accountId: string): LarkWorkbenchConfig {
    return (
      this.state.configs.find((c) => c.accountId === accountId) ?? { accountId, enabled: false }
    );
  }
  private accountChats(accountId: string) {
    return new Map(
      this.state.conversations
        .filter((entry) => entry.accountId === accountId)
        .map((entry) => [entry.chatId, entry] as const),
    );
  }
  profileSummaries(accountId: string, accountVersion?: number): WorkbenchProfileSummary[] {
    return this.state.profiles
      .filter(
        (entry) =>
          entry.profile.accountId === accountId &&
          (accountVersion === undefined || entry.accountVersion === accountVersion),
      )
      .map((entry) => ({
        userId: entry.profile.userId,
        name: entry.profile.name,
        avatarUrl: entry.profile.avatarUrl,
        chatterType: entry.chatterType,
      }));
  }
  configs(accountId?: string) {
    return structuredClone(
      this.state.configs.filter((c) => !accountId || c.accountId === accountId),
    );
  }
  async configure(config: Pick<LarkWorkbenchConfig, "accountId"> & Partial<LarkWorkbenchConfig>) {
    return this.apply((state) => {
      const old = state.configs.find((c) => c.accountId === config.accountId);
      const next = { enabled: false, ...old, ...config };
      if (old && isSameStoredValue(old, next)) return { result: next, changed: false };
      state.configs = [...state.configs.filter((c) => c.accountId !== config.accountId), next];
      return { result: next, changed: true };
    });
  }
  profile(accountId: string, accountVersion: number, userId: string) {
    return structuredClone(
      this.state.profiles.find(
        (entry) =>
          entry.profile.accountId === accountId &&
          entry.accountVersion === accountVersion &&
          entry.profile.userId === userId,
      ),
    );
  }
  async saveProfiles(entries: StoredWorkbenchProfile[], validate?: () => void) {
    return this.mutate((state) => {
      validate?.();
      for (const entry of entries) {
        let profile = LarkWorkbenchProfileSchema.parse(entry.profile);
        const matches = (value: StoredWorkbenchProfile) =>
          value.profile.accountId === profile.accountId && value.profile.userId === profile.userId;
        if (
          state.profiles.some(
            (value) => matches(value) && value.accountVersion > entry.accountVersion,
          )
        )
          continue;
        const previous = state.profiles.find(
          (value) => matches(value) && value.accountVersion === entry.accountVersion,
        );
        profile = mergeWorkbenchProfileBasics(previous?.profile, profile);
        // A delayed preview refresh must not erase a separately fetched detail result.
        if (entry.detailExpires === undefined && previous?.detailExpires !== undefined)
          profile = {
            ...profile,
            departmentNames: previous.profile.departmentNames,
            departmentError: previous.profile.departmentError,
          };
        state.profiles = [
          ...state.profiles.filter((value) => !matches(value)),
          {
            profile,
            accountVersion: entry.accountVersion,
            expires: entry.expires,
            detailExpires: entry.detailExpires ?? previous?.detailExpires,
            chatterType: entry.chatterType ?? previous?.chatterType,
          },
        ];
      }
      state.profiles = state.profiles.slice(-10000);
    });
  }
  conversations(accountId?: string) {
    return structuredClone(
      this.state.conversations.filter((c) => !accountId || c.accountId === accountId),
    );
  }
  async conversation(value: LarkWorkbenchConversation) {
    return this.apply((state) => this.applyConversation(state, value));
  }
  private applyConversation(
    state: Snapshot,
    value: LarkWorkbenchConversation,
  ): { result: LarkWorkbenchConversation; changed: boolean } {
    const old = state.conversations.find(
      (c) => c.accountId === value.accountId && c.chatId === value.chatId,
    );
    const next = { ...old, ...value, settings: value.settings ?? old?.settings };
    if (old && isSameStoredValue(old, next)) return { result: next, changed: false };
    state.conversations = [
      ...state.conversations.filter(
        (c) => c.accountId !== value.accountId || c.chatId !== value.chatId,
      ),
      next,
    ];
    return { result: next, changed: true };
  }
  async ingest(input: LarkWorkbenchIngestInput) {
    return this.apply((state) => {
      const outcome = this.applyIngest(state, input);
      return {
        result: outcome.result,
        changed: outcome.changed,
        messages: outcome.message ? [outcome.message] : undefined,
        matters: outcome.matter ? [outcome.matter] : undefined,
      };
    });
  }
  // History sync prepares a page of messages up front so the whole page is flushed in one
  // journal append instead of rewriting the snapshot once per message.
  async ingestBatch(entries: LarkWorkbenchIngestEntry[]) {
    return this.apply((state) => {
      let changed = false;
      const messages: LarkWorkbenchMessage[] = [];
      const matters = new Map<string, LarkWorkbenchMatter>();
      const results: Array<LarkWorkbenchMessage | undefined> = [];
      for (const entry of entries) {
        if (entry.conversation)
          changed = this.applyConversation(state, entry.conversation).changed || changed;
        if (!entry.input) {
          results.push(undefined);
          continue;
        }
        const outcome = this.applyIngest(state, entry.input);
        changed = outcome.changed || changed;
        if (outcome.message) messages.push(outcome.message);
        if (outcome.matter) matters.set(outcome.matter.id, outcome.matter);
        results.push(outcome.result);
      }
      return { result: results, changed, messages, matters: [...matters.values()] };
    });
  }
  // oxlint-disable-next-line complexity -- Preserve source fields, categories and manual completion in one atomic snapshot mutation.
  private applyIngest(
    state: Snapshot,
    input: LarkWorkbenchIngestInput,
  ): {
    result: LarkWorkbenchMessage | undefined;
    changed: boolean;
    message?: LarkWorkbenchMessage;
    matter?: LarkWorkbenchMatter;
  } {
    const config = state.configs.find((c) => c.accountId === input.accountId);
    if (!config?.enabled) return { result: undefined, changed: false };
    const m = input.message;
    const old = state.messages.find(
      (v) => v.accountId === input.accountId && v.messageId === m.messageId,
    );
    if (old && old.accountVersion > input.accountVersion)
      throw new Error("Stale account credential version");
    const outbound = m.fromId === input.userId || input.source === "outbound";
    const senderType = workbenchSenderType(m.raw);
    if (!outbound && isIgnoredWorkbenchMessage(config, m))
      return { result: undefined, changed: false };
    const conversation = state.conversations.find(
      (c) => c.accountId === input.accountId && c.chatId === m.chatId,
    );
    if (config.blockedChatIds?.length || config.blockedBotIds?.length) {
      const chatType = m.chatType === 1 ? "private" : "group";
      const blockedChat = config.blockedChatIds?.includes(m.chatId) === true;
      const blockedSender = config.blockedBotIds?.includes(m.fromId) === true;
      const blockedCounterpart =
        chatType === "private" &&
        Boolean(
          conversation?.counterpartId && config.blockedBotIds?.includes(conversation.counterpartId),
        );
      if (blockedChat || blockedSender || blockedCounterpart)
        return { result: old, changed: false };
    }
    const groupRules = evaluateWorkbenchGroupRules(config, m, conversation);
    const info = meeting(m.raw);
    const categories: LarkWorkbenchMessage["categories"] = old?.categories.slice() ?? [];
    if (!outbound && !old) {
      if (m.chatType === 1 && senderType !== "bot" && !categories.includes("private"))
        categories.push("private");
      if (
        m.chatType !== 1 &&
        (m.atUserIds.includes(input.userId) || groupRules.mentionAll) &&
        !categories.includes("mention")
      )
        categories.push("mention");
      if (info && !categories.includes("meeting")) categories.push("meeting");
      if (groupRules.watched && !categories.includes("watched_group") && m.chatType !== 1)
        categories.push("watched_group");
      if (config.watchedUserIds?.includes(m.fromId) && !categories.includes("watched_user"))
        categories.push("watched_user");
    }
    const images = personalCommandResources(m)
      .filter((resource) => resource.type === "image")
      .map((resource) =>
        resource.url ? { key: resource.key, url: resource.url } : { key: resource.key },
      );
    const resolvedImages = images.length ? images : old?.images;
    const value: LarkWorkbenchMessage = {
      id:
        old?.id ??
        createHash("sha256")
          .update(JSON.stringify([input.accountId, m.messageId]))
          .digest("hex"),
      accountId: input.accountId,
      accountVersion: input.accountVersion,
      messageId: m.messageId,
      chatId: old?.chatId ?? m.chatId,
      chatType: m.chatType === 1 ? "private" : "group",
      threadId: old?.threadId ?? (m.threadId || m.rootId || undefined),
      rootId: old?.rootId ?? (m.rootId || undefined),
      senderId: old?.senderId ?? m.fromId,
      senderType,
      senderName: typeof m.raw.senderName === "string" ? m.raw.senderName : old?.senderName,
      senderAvatarUrl:
        typeof m.raw.senderAvatarUrl === "string" && m.raw.senderAvatarUrl
          ? m.raw.senderAvatarUrl
          : old?.senderAvatarUrl,
      chatName: conversation?.name,
      content: m.content,
      ...(resolvedImages?.length ? { images: resolvedImages } : {}),
      raw: compactStoredRaw(m.raw),
      createTime: old?.createTime ?? millis(m.createTime),
      position: m.position || old?.position,
      outbound,
      source: old?.source ?? input.source,
      categories: outbound ? [] : categories,
      meeting: info ?? old?.meeting,
      completed: old?.completed ?? false,
      completedAt: old?.completedAt,
      deleted: m.raw.status === 2 || m.raw.isDeleted === true || old?.deleted,
      edited:
        old?.edited ||
        (Boolean(old && old.content !== m.content) &&
          !(m.type === 6 && old?.content === "[系统消息]")),
    };
    const hasConversation = state.conversations.some(
      (c) => c.accountId === input.accountId && c.chatId === m.chatId,
    );
    // Warm/history sync replays already-stored messages; persisting an identical record burned
    // a full core and hundreds of MB of disk writes per replay.
    if (old && isSameStoredValue(old, value)) {
      if (hasConversation) return { result: old, changed: false };
      state.conversations = [
        ...state.conversations,
        {
          accountId: input.accountId,
          chatId: m.chatId,
          chatType: value.chatType,
          name: m.chatId,
        },
      ];
      return { result: old, changed: true };
    }
    state.messages = [
      ...state.messages.filter(
        (v) => v.accountId !== input.accountId || v.messageId !== m.messageId,
      ),
      value,
    ];
    let changed = false;
    if (!hasConversation) {
      state.conversations = [
        ...state.conversations,
        {
          accountId: input.accountId,
          chatId: m.chatId,
          chatType: value.chatType,
          name: m.chatId,
        },
      ];
      changed = true;
    }
    const chatMessages = state.messages.filter(
      (message) => message.accountId === input.accountId && message.chatId === value.chatId,
    );
    const existingMatter = state.matters.find(
      (matter) => matter.accountId === input.accountId && matter.chatId === value.chatId,
    );
    const matter = buildChatMatter({
      accountId: input.accountId,
      chatId: value.chatId,
      messages: chatMessages,
      existing: existingMatter,
      reopen: !old && !value.outbound,
    });
    let storedMatter: LarkWorkbenchMatter | undefined;
    if (matter && (!existingMatter || !isSameStoredValue(existingMatter, matter))) {
      state.matters = [...state.matters.filter((entry) => entry.id !== matter.id), matter];
      storedMatter = matter;
    }
    return { result: value, changed, message: value, matter: storedMatter };
  }
  private counts(accountId: string): LarkWorkbenchCounts {
    const config = this.accountConfig(accountId);
    const chats = this.accountChats(accountId);
    const messages = this.state.messages.filter(
      (m) => m.accountId === accountId && !isBlockedWorkbenchMessage(config, chats, m),
    );
    const counts: LarkWorkbenchCounts = {
      all: 0,
      messages: messages.length,
      private: 0,
      bot_private: messages.filter(
        (m) => !m.outbound && m.chatType === "private" && m.senderType === "bot",
      ).length,
      mention: 0,
      meeting: 0,
      watched_group: 0,
      watched_user: 0,
      completed: 0,
      summarized: 0,
    };
    for (const matter of this.state.matters.filter(
      (m) => m.accountId === accountId && !isBlockedWorkbenchMatter(config, chats, m),
    )) {
      if (matter.completed) {
        counts.completed++;
        continue;
      }
      if (matter.categories.length) {
        counts.all++;
        if (matter.summary.trim()) counts.summarized = (counts.summarized ?? 0) + 1;
      }
      for (const category of matter.categories) counts[category]++;
    }
    counts.meeting = this.meetingsFor(accountId).filter((item) => !item.completed).length;
    return counts;
  }
  private meetingsFor(accountId: string) {
    const currentConfig = this.accountConfig(accountId);
    const chats = this.accountChats(accountId);
    return buildWorkbenchMeetings({
      accountId,
      messages: this.state.messages.filter(
        (message) =>
          message.accountId === accountId &&
          !isBlockedWorkbenchMessage(currentConfig, chats, message),
      ),
      matters: this.state.matters.filter(
        (matter) =>
          matter.accountId === accountId && !isBlockedWorkbenchMatter(currentConfig, chats, matter),
      ),
      meetingStates: this.state.meetingStates,
      autoCompleteEmptyMeetings:
        this.state.configs.find((config) => config.accountId === accountId)
          ?.autoCompleteEmptyMeetings === true,
    });
  }
  messages(action: Extract<LarkWorkbenchAction, { op: "messages" }>) {
    const all = this.state.messages.filter((m) => m.accountId === action.accountId);
    const counts = this.counts(action.accountId);
    const filter = action.filter ?? "all";
    const messageIds = action.messageIds ? new Set(action.messageIds) : undefined;
    const search = action.search?.trim().toLocaleLowerCase();
    const config = this.accountConfig(action.accountId);
    const chats = this.accountChats(action.accountId);
    const names = new Map(
      this.state.profiles
        .filter((p) => p.profile.accountId === action.accountId)
        .map((p) => [JSON.stringify([p.accountVersion, p.profile.userId]), p.profile.name]),
    );
    const matchesSearch = (m: LarkWorkbenchMessage) => {
      if (!search) return true;
      const chat = chats.get(m.chatId);
      const sender = names.get(JSON.stringify([m.accountVersion, m.senderId]));
      const counterpart =
        chat?.chatType === "private" && chat.counterpartId
          ? names.get(JSON.stringify([m.accountVersion, chat.counterpartId]))
          : undefined;
      return [
        m.content,
        m.senderName,
        m.chatName,
        m.meeting?.title,
        sender,
        chat?.name,
        counterpart,
      ].some((text) => text?.toLocaleLowerCase().includes(search));
    };
    const matchesCategory = (m: LarkWorkbenchMessage) => {
      if (filter === "messages") return true;
      if (filter === "all") return m.categories.length > 0;
      if (filter === "bot_private")
        return !m.outbound && m.chatType === "private" && m.senderType === "bot";
      return m.categories.includes(filter);
    };
    const sorted = all
      .filter(
        (m) =>
          !isBlockedWorkbenchMessage(config, chats, m) &&
          matchesCategory(m) &&
          matchesSearch(m) &&
          (!messageIds || messageIds.has(m.messageId)) &&
          (!action.chatId || m.chatId === action.chatId) &&
          (!action.threadId ||
            m.threadId === action.threadId ||
            m.rootId === action.threadId ||
            m.messageId === action.threadId) &&
          (action.completed === undefined || m.completed === action.completed),
      )
      .sort((a, b) => b.createTime - a.createTime || b.id.localeCompare(a.id));
    const offset = action.cursor ? sorted.findIndex((m) => m.id === action.cursor) + 1 : 0;
    const messages = sorted.slice(offset, offset + (action.limit ?? 100));
    const hasMore = offset + messages.length < sorted.length;
    const followedMessages = sorted
      .filter((message) => isFollowedWorkbenchMessage(config, chats, message))
      .slice(0, 5);
    return structuredClone({
      messages,
      followedMessages,
      counts,
      hasMore,
      cursor: hasMore ? messages.at(-1)!.id : null,
    });
  }
  matter(accountId: string, matterId: string) {
    return structuredClone(
      this.state.matters.find((matter) => matter.accountId === accountId && matter.id === matterId),
    );
  }
  matterByChat(accountId: string, chatId: string) {
    return structuredClone(
      this.state.matters.find(
        (matter) => matter.accountId === accountId && matter.chatId === chatId,
      ),
    );
  }
  mattersForAccount(accountId: string) {
    return structuredClone(this.state.matters.filter((matter) => matter.accountId === accountId));
  }
  mattersAwaitingSummary(accountId?: string, includeFailures = false) {
    const statuses = includeFailures
      ? new Set(["pending", "updating", "error", "unconfigured"])
      : new Set(["pending", "updating"]);
    const blockedChats = new Map<string, Map<string, LarkWorkbenchConversation>>();
    return structuredClone(
      this.state.matters.filter((matter) => {
        if (accountId && matter.accountId !== accountId) return false;
        if (!statuses.has(matter.summaryStatus)) return false;
        const config = this.accountConfig(matter.accountId);
        if (!config.blockedChatIds?.length && !config.blockedBotIds?.length) return true;
        let chats = blockedChats.get(matter.accountId);
        if (!chats) {
          chats = this.accountChats(matter.accountId);
          blockedChats.set(matter.accountId, chats);
        }
        return !isBlockedWorkbenchMatter(config, chats, matter);
      }),
    );
  }
  message(accountId: string, messageId: string) {
    return structuredClone(
      this.state.messages.find(
        (message) => message.accountId === accountId && message.messageId === messageId,
      ),
    );
  }
  async updateMessagePosition(accountId: string, messageId: string, position: number) {
    return this.apply((state) => {
      const index = state.messages.findIndex(
        (message) => message.accountId === accountId && message.messageId === messageId,
      );
      if (index < 0) return { result: false, changed: false };
      const current = state.messages[index]!;
      if (current.position === position) return { result: false, changed: false };
      const next = state.messages.map((message, at) =>
        at === index ? { ...current, position } : message,
      );
      state.messages = next;
      return {
        result: true,
        changed: false,
        messages: [next[index]!],
      };
    });
  }
  matterMessages(accountId: string, chatId: string) {
    return structuredClone(
      this.state.messages.filter(
        (message) =>
          message.accountId === accountId &&
          message.chatId === chatId &&
          (message.outbound || message.categories.length > 0),
      ),
    );
  }
  assistantMessages(accountId: string) {
    const config = this.accountConfig(accountId);
    const chats = this.accountChats(accountId);
    return structuredClone(
      this.state.messages.filter(
        (message) =>
          message.accountId === accountId && !isBlockedWorkbenchMessage(config, chats, message),
      ),
    );
  }
  assistantMatters(accountId: string) {
    const config = this.accountConfig(accountId);
    const chats = this.accountChats(accountId);
    return structuredClone(
      this.state.matters.filter(
        (matter) =>
          matter.accountId === accountId && !isBlockedWorkbenchMatter(config, chats, matter),
      ),
    );
  }
  assistantDigest(accountId: string): LarkWorkbenchAssistantDigest | undefined {
    return structuredClone(this.state.assistantDigests[accountId]);
  }
  saveAssistantDigest(value: LarkWorkbenchAssistantDigest) {
    return this.apply((state) => {
      const old = state.assistantDigests[value.accountId];
      if (old && isSameStoredValue(old, value)) return { result: undefined, changed: false };
      state.assistantDigests = { ...state.assistantDigests, [value.accountId]: value };
      return { result: undefined, changed: true };
    });
  }
  async updateMatterSummary(input: {
    accountId: string;
    chatId: string;
    expectedRevision?: number;
    patch: Partial<
      Pick<
        LarkWorkbenchMatter,
        | "summary"
        | "summaryStatus"
        | "summaryError"
        | "summaryUpdatedAt"
        | "summarySourceMessageIds"
        | "summaryContextDigests"
        | "subMatters"
      >
    >;
  }): Promise<boolean> {
    return this.apply((state) => {
      const index = state.matters.findIndex(
        (matter) => matter.accountId === input.accountId && matter.chatId === input.chatId,
      );
      if (index < 0) return { result: false, changed: false };
      const current = state.matters[index]!;
      if (
        input.expectedRevision !== undefined &&
        current.summaryRevision !== input.expectedRevision
      )
        return { result: false, changed: false };
      const next = { ...current, ...input.patch };
      if (isDeepStrictEqual(current, next)) return { result: true, changed: false };
      state.matters = state.matters.map((matter, position) => (position === index ? next : matter));
      return { result: true, changed: false, matters: [next] };
    });
  }
  async updateMatterSettings(
    accountId: string,
    matterId: string,
    settings: LarkWorkbenchMatterSettings,
  ): Promise<boolean> {
    return this.apply((state) => {
      const index = state.matters.findIndex(
        (matter) => matter.accountId === accountId && matter.id === matterId,
      );
      if (index < 0) return { result: false, changed: false };
      const current = state.matters[index]!;
      const next = { ...current, settings };
      if (isSameStoredValue(current, next)) return { result: true, changed: false };
      state.matters = state.matters.map((matter, position) => (position === index ? next : matter));
      return { result: true, changed: false, matters: [next] };
    });
  }
  // oxlint-disable-next-line complexity -- Matter search spans linked source messages and cached identities.
  matters(action: Extract<LarkWorkbenchAction, { op: "matters" }>) {
    const filter = action.filter ?? "all";
    const search = action.search?.trim().toLocaleLowerCase();
    const messages = this.state.messages.filter((m) => m.accountId === action.accountId);
    const messagesById = new Map(messages.map((m) => [m.messageId, m]));
    const config = this.accountConfig(action.accountId);
    const chats = this.accountChats(action.accountId);
    const names = new Map(
      this.state.profiles
        .filter((p) => p.profile.accountId === action.accountId)
        .map((p) => [JSON.stringify([p.accountVersion, p.profile.userId]), p.profile.name]),
    );
    const matchesSearch = (matter: LarkWorkbenchMatter) => {
      if (!search) return true;
      const chat = chats.get(matter.chatId);
      const counterpart =
        chat?.chatType === "private" && chat.counterpartId
          ? names.get(JSON.stringify([matter.accountVersion, chat.counterpartId]))
          : undefined;
      const linked = matter.messageIds
        .map((id) => messagesById.get(id))
        .filter((message): message is LarkWorkbenchMessage => message !== undefined);
      const terms = [
        matter.preview,
        matter.previewSenderName,
        matter.chatName,
        matter.summary,
        chat?.name,
        counterpart,
        ...matter.senderIds.map((id) => names.get(JSON.stringify([matter.accountVersion, id]))),
        ...linked.flatMap((message) => [
          message.content,
          message.senderName,
          message.meeting?.title,
        ]),
      ];
      for (const subMatter of matter.subMatters) terms.push(subMatter.title, subMatter.summary);
      return terms.some((text) => text?.toLocaleLowerCase().includes(search));
    };
    const matchesCategory = (matter: LarkWorkbenchMatter) => {
      if (filter === "all" || filter === "messages") return matter.categories.length > 0;
      if (filter === "bot_private") return false;
      return matter.categories.includes(filter);
    };
    const sorted = this.state.matters
      .filter(
        (matter) =>
          matter.accountId === action.accountId &&
          !isBlockedWorkbenchMatter(config, chats, matter) &&
          matchesCategory(matter) &&
          matchesSearch(matter) &&
          (!action.summarized || matter.summary.trim().length > 0) &&
          (action.completed === undefined || matter.completed === action.completed),
      )
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt || b.id.localeCompare(a.id));
    const offset = action.cursor ? sorted.findIndex((m) => m.id === action.cursor) + 1 : 0;
    const page = sorted.slice(offset, offset + (action.limit ?? 100));
    const hasMore = offset + page.length < sorted.length;
    const followedMatters = sorted
      .filter((matter) => isFollowedWorkbenchMatter(config, chats, matter))
      .slice(0, 5);
    return structuredClone({
      matters: page,
      followedMatters,
      counts: this.counts(action.accountId),
      hasMore,
      cursor: hasMore ? page.at(-1)!.id : null,
    });
  }
  meetings(action: Extract<LarkWorkbenchAction, { op: "meetings" }>) {
    const search = action.search?.trim() ?? "";
    const sorted = this.meetingsFor(action.accountId).filter((item) => {
      if (action.status === "completed" && item.status !== "completed") return false;
      if (action.status === "upcoming" && item.status === "completed") return false;
      if (action.completed !== undefined && item.completed !== action.completed) return false;
      return meetingMatchesSearch(item, search);
    });
    const offset = action.cursor ? sorted.findIndex((item) => item.id === action.cursor) + 1 : 0;
    const page: LarkWorkbenchMeetingItem[] = sorted.slice(offset, offset + (action.limit ?? 100));
    const hasMore = offset + page.length < sorted.length;
    return structuredClone({
      meetings: page,
      counts: this.counts(action.accountId),
      hasMore,
      cursor: hasMore ? page.at(-1)!.id : null,
    });
  }
  completeMeeting(accountId: string, meetingIds: string[], completed: boolean) {
    const ids = new Set(meetingIds);
    return this.apply((state) => {
      const config = state.configs.find((entry) => entry.accountId === accountId);
      const valid = new Set(
        buildWorkbenchMeetings({
          accountId,
          messages: state.messages,
          matters: state.matters,
          meetingStates: state.meetingStates,
          autoCompleteEmptyMeetings: config?.autoCompleteEmptyMeetings === true,
        }).map((item) => item.id),
      );
      const completedAt = completed ? new Date().toISOString() : null;
      const next = { ...state.meetingStates };
      let changed = false;
      for (const meetingId of ids) {
        if (!valid.has(meetingId)) continue;
        const key = meetingStateKey(accountId, meetingId);
        const previous = next[key];
        if (previous?.completed === completed) continue;
        next[key] = { completed, completedAt };
        changed = true;
      }
      if (!changed) return { result: undefined, changed: false };
      state.meetingStates = next;
      return { result: undefined, changed: true };
    });
  }
  complete(accountId: string, messageIds: string[], completed: boolean) {
    const ids = new Set(messageIds);
    return this.apply((state) => {
      const messages: LarkWorkbenchMessage[] = [];
      const completedAt = completed ? new Date().toISOString() : null;
      state.messages = state.messages.map((m) => {
        if (m.accountId !== accountId || (!ids.has(m.messageId) && !ids.has(m.id))) return m;
        if (m.completed === completed) return m;
        const next = { ...m, completed, completedAt };
        messages.push(next);
        return next;
      });
      const matters = syncMatterCompletion(state.matters, state.messages);
      const updatedMatters = matters.filter(
        (matter, index) => !isDeepStrictEqual(matter, state.matters[index]),
      );
      if (updatedMatters.length) state.matters = matters;
      return { result: undefined, changed: false, messages, matters: updatedMatters };
    });
  }
  completeMatter(accountId: string, matterIds: string[], completed: boolean) {
    const ids = new Set(matterIds);
    return this.apply((state) => {
      const targets = state.matters.filter(
        (matter) => matter.accountId === accountId && ids.has(matter.id),
      );
      if (!targets.length) return { result: undefined, changed: false };
      const messageIds = new Set(targets.flatMap((matter) => matter.messageIds));
      const completedAt = completed ? new Date().toISOString() : null;
      const updatedMatters: LarkWorkbenchMatter[] = [];
      state.matters = state.matters.map((matter) => {
        if (matter.accountId !== accountId || !ids.has(matter.id)) return matter;
        if (matter.completed === completed) return matter;
        const next = { ...matter, completed, completedAt };
        updatedMatters.push(next);
        return next;
      });
      const messages: LarkWorkbenchMessage[] = [];
      state.messages = state.messages.map((message) => {
        if (
          message.accountId !== accountId ||
          !messageIds.has(message.messageId) ||
          message.completed === completed
        )
          return message;
        const next = { ...message, completed, completedAt };
        messages.push(next);
        return next;
      });
      return { result: undefined, changed: false, messages, matters: updatedMatters };
    });
  }
  syncStatus(accountId: string) {
    return structuredClone(this.state.sync.find((s) => s.accountId === accountId));
  }
  setSync(value: LarkWorkbenchSyncStatus) {
    return this.apply((state) => {
      const old = state.sync.find((s) => s.accountId === value.accountId);
      if (old && isSameStoredValue(old, value)) return { result: undefined, changed: false };
      state.sync = [...state.sync.filter((s) => s.accountId !== value.accountId), value];
      return { result: undefined, changed: true };
    });
  }
  receipt(accountId: string, clientRequestId: string) {
    return structuredClone(
      this.state.receipts.find(
        (r) => r.accountId === accountId && r.clientRequestId === clientRequestId,
      ),
    );
  }
  putReceipt(value: LarkWorkbenchSendReceipt & { text: string }) {
    return this.apply((state) => {
      const old = state.receipts.find(
        (r) => r.accountId === value.accountId && r.clientRequestId === value.clientRequestId,
      );
      if (old && isSameStoredValue(old, value)) return { result: undefined, changed: false };
      state.receipts = [
        ...state.receipts.filter(
          (r) => r.accountId !== value.accountId || r.clientRequestId !== value.clientRequestId,
        ),
        value,
      ];
      return { result: undefined, changed: true };
    });
  }
  binding(key: string) {
    return this.state.bindings[key];
  }
  // Agents bound to this chat: automatic summaries/handling plus manual AI requests.
  boundAgentIds(accountId: string, chatId: string): string[] {
    const agents = new Set<string>();
    for (const [key, agentId] of Object.entries(this.state.bindings)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(key);
      } catch {
        continue;
      }
      if (!Array.isArray(parsed)) continue;
      const scoped =
        parsed[0] === "matter-summary" || parsed[0] === "matter-handle"
          ? parsed[1] === accountId && parsed[2] === chatId
          : parsed[0] === accountId && parsed[1] === chatId;
      if (scoped) agents.add(agentId);
    }
    return [...agents];
  }
  bind(key: string, agentId: string) {
    return this.apply((state) => {
      if (state.bindings[key] === agentId) return { result: undefined, changed: false };
      state.bindings = { ...state.bindings, [key]: agentId };
      return { result: undefined, changed: true };
    });
  }
  unbind(key: string) {
    return this.apply((state) => {
      if (!(key in state.bindings)) return { result: undefined, changed: false };
      const bindings = { ...state.bindings };
      delete bindings[key];
      state.bindings = bindings;
      return { result: undefined, changed: true };
    });
  }
  unbindMatterSummary(accountId: string) {
    return this.apply((state) => {
      const bindings = { ...state.bindings };
      let changed = false;
      for (const key of Object.keys(bindings)) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(key);
        } catch {
          continue;
        }
        if (Array.isArray(parsed) && parsed[0] === "matter-summary" && parsed[1] === accountId) {
          delete bindings[key];
          changed = true;
        }
      }
      if (!changed) return { result: undefined, changed: false };
      state.bindings = bindings;
      return { result: undefined, changed: true };
    });
  }
}
