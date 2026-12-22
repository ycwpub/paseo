import { createHash } from "node:crypto";
import path from "node:path";
import type {
  LarkUserMode,
  LarkUserTask,
  LarkUserIdentityAction,
  LarkUserChat,
  LarkUserChatRange,
} from "@getpaseo/protocol/channel/lark/user-identity";
import { LarkUserMessageSchema } from "@getpaseo/protocol/channel/lark/user-identity";
import type { NormalizedLarkMessageEvent } from "../lark-message-format.js";
import { evaluateLarkRuleTreePolicy } from "../lark-rule-tree.js";
import { isLarkMessageActiveTime } from "../lark-message-rule-matcher.js";
import {
  LarkProtocolClient,
  type LarkProtocolClientLike,
  type LarkChatDirectoryOptions,
  type LarkGroupSearchResult,
} from "./protocol/client.js";
import { LarkChatDirectory } from "./chat-directory.js";
import type { LarkIncomingMessage } from "./protocol/proto.js";
import type { LarkContactInfo } from "./protocol/proto.js";
import { LarkUserStore } from "./store.js";
import { LarkThreadBackfillStore } from "./protocol/thread-backfill-store.js";
import { resolvePersonalReplyTarget } from "./reply-target.js";
import { LarkUserError, safePersonalError } from "./errors.js";
import type { LarkUserCredentials } from "./types.js";
import { personalSenderType, withPersonalSenderType } from "./personal-sender.js";

export interface PersonalAgentInput {
  mode: LarkUserMode;
  task: LarkUserTask;
  prompt: string;
  agentId: string | null;
  classification?: boolean;
  onAgent?: (agentId: string) => Promise<void>;
}
export interface PersonalMessageObservation {
  accountId: string;
  version: number;
  message: LarkIncomingMessage;
  source: LarkUserTask["source"];
  commandEligible?: boolean;
}
interface Connection {
  client: LarkProtocolClientLike;
  version: number;
  startedAt: number;
  commandStartTime: number;
  syncing?: Promise<void>;
}
interface DirectoryResult {
  chats: LarkUserChat[];
  chatQuery: LarkUserChatRange & { complete: boolean; missingTimeCount: number };
}
const millis = (n: number) => (n > 0 && n < 1e12 ? n * 1000 : n);

export function personalEvent(task: LarkUserTask): NormalizedLarkMessageEvent {
  const m = task.message;
  return {
    eventId: m.messageId,
    messageId: m.messageId,
    chatId: m.chatId,
    chatType: m.chatType === "private" ? "p2p" : "group",
    messageType: m.raw.type === 14 ? "interactive" : "text",
    openId: m.senderId,
    senderType: personalSenderType(m.raw),
    unionId: null,
    displayName: m.senderName,
    topicName: m.chatName,
    text: m.content,
    threadId: m.threadId || null,
    rootMessageId: m.rootId || null,
    createTime: m.createTime,
    rawMessage: m.raw,
  };
}

export class LarkUserRuntime {
  private running = false;
  private timer?: NodeJS.Timeout;
  private readonly connections = new Map<string, Connection>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly agents = new Map<string, string>();
  private readonly background = new Set<Promise<unknown>>();
  private readonly directory = new LarkChatDirectory();
  // Connection ownership invalidates cached groups after logout or credential replacement.
  private readonly groupDirectoryCache = new WeakMap<
    Connection,
    { expiresAt: number; value: DirectoryResult }
  >();
  private readonly groupSearchCache = new WeakMap<
    Connection,
    Map<
      string,
      {
        value?: LarkGroupSearchResult;
        expiresAt: number;
        pending?: Promise<LarkGroupSearchResult>;
      }
    >
  >();
  private readonly contactCache = new WeakMap<
    Connection,
    Map<
      string,
      {
        value?: LarkContactInfo[];
        expiresAt: number;
        pending?: Promise<LarkContactInfo[]>;
      }
    >
  >();
  private observer?: (input: PersonalMessageObservation) => Promise<boolean>;
  private workbenchObserver?: (input: PersonalMessageObservation) => Promise<void>;
  observeWorkbench(observer: (input: PersonalMessageObservation) => Promise<void>) {
    this.workbenchObserver = observer;
  }
  private migrated: (modeId: string) => boolean = () => false;
  constructor(
    private readonly options: {
      store: LarkUserStore;
      createClient?: (credentials: LarkUserCredentials) => LarkProtocolClientLike;
      run: (input: PersonalAgentInput) => Promise<{ agentId: string; text: string }>;
      finish?: (agentId: string, mode: LarkUserMode) => Promise<void>;
    },
  ) {}
  private get store() {
    return this.options.store;
  }
  observeMessages(
    observer: (input: PersonalMessageObservation) => Promise<boolean>,
    migrated: (modeId: string) => boolean,
    sharedEnabled: (modeId: string) => boolean = () => true,
  ) {
    this.observer = observer;
    this.migrated = migrated;
    this.sharedEnabled = sharedEnabled;
  }
  private sharedEnabled: (modeId: string) => boolean = () => true;
  requireConnection(accountId: string, version?: number) {
    const account = this.store.account(accountId);
    const connection = this.connections.get(accountId);
    if (
      !this.running ||
      !account ||
      !connection ||
      !this.store.credentials(accountId) ||
      account.state === "expired" ||
      account.version !== connection.version ||
      (version !== undefined && account.version !== version)
    ) {
      throw new LarkUserError("个人账号已退出、凭证已变化或连接不可用，请重新登录。");
    }
    return { account, client: connection.client };
  }
  private track(promise: Promise<unknown>) {
    this.background.add(promise);
    void promise.catch(() => undefined).finally(() => this.background.delete(promise));
  }
  async start() {
    if (this.running) return;
    this.running = true;
    await this.refresh();
    // Only tasks durably admitted before a crash are resumed; interrupted sends are unknown.
    for (const task of this.store.tasks(undefined, Number.MAX_SAFE_INTEGER).toReversed()) {
      if (task.status === "pending") this.enqueueTask(task);
    }
    this.timer = setInterval(() => {
      for (const id of this.connections.keys()) this.track(this.sync(id));
    }, 30_000);
    this.timer.unref();
  }
  async stop() {
    this.running = false;
    this.directory.stop();
    clearInterval(this.timer);
    const connections = [...this.connections.values()];
    this.connections.clear();
    await Promise.all(connections.map((c) => c.client.stop()));
    // Agents may be waiting for permission; stopping the channel must not await them.
  }
  async refresh() {
    for (const [id, c] of this.connections) {
      const account = this.store.account(id);
      if (!account || account.version !== c.version || !this.store.credentials(id)) {
        this.directory.cancel(id);
        this.connections.delete(id);
        await c.client.stop();
      }
    }
    if (!this.running) return;
    for (const account of this.store.snapshot().accounts) {
      const credentials = this.store.credentials(account.id);
      if (!credentials || this.connections.has(account.id) || account.state === "expired") continue;
      const startedAt = Date.now();
      const commandStartTime = await this.store.ensureCommandStartTime(
        account.id,
        account.version,
        startedAt,
      );
      if (
        !this.running ||
        this.connections.has(account.id) ||
        this.store.account(account.id)?.version !== account.version
      )
        continue;
      const client =
        this.options.createClient?.(credentials) ??
        new LarkProtocolClient({
          credentials,
          threadBackfillStore: new LarkThreadBackfillStore(
            path.dirname(this.store.filePath),
            account.id,
            account.version,
          ),
        });
      const connection: Connection = {
        client,
        version: account.version,
        startedAt,
        commandStartTime,
      };
      this.connections.set(account.id, connection);
      await this.store.setStatus(account.id, account.version, "connecting");
      client.start({
        onMessage: (message, meta) =>
          this.receive(
            account.id,
            account.version,
            message,
            meta?.backfill ? "backfill" : "realtime",
          ),
        onStatus: (status) => {
          if (this.connections.get(account.id) !== connection) return;
          if (status.state === "expired") this.directory.cancel(account.id);
          let error: string | null = null;
          if (status.error)
            error =
              status.state === "expired"
                ? "个人账号登录已失效，请重新扫码。"
                : "正在重新连接个人账号。";
          this.track(this.store.setStatus(account.id, account.version, status.state, error));
          if (status.state === "connected") this.track(this.sync(account.id));
        },
      });
    }
  }
  async sync(accountId: string) {
    const connection = this.connections.get(accountId);
    if (!connection?.client.syncRecent || !this.running) return;
    if (connection.syncing) return connection.syncing;
    const until = Date.now();
    connection.syncing = (async () => {
      try {
        const cursor = this.store.cursor(accountId) || connection.startedAt;
        const modes = this.store
          .snapshot()
          .modes.filter(
            (mode) => mode.accountId === accountId && mode.enabled && !this.migrated(mode.id),
          );
        const chatIds =
          !this.observer && modes.length && modes.every((mode) => mode.listenChats.length)
            ? [...new Set(modes.flatMap((mode) => mode.listenChats))]
            : undefined;
        await connection.client.syncRecent!(Math.max(0, cursor - 30_000), {
          backfill: true,
          ...(chatIds ? { chatIds } : {}),
        });
        if (this.connections.get(accountId) === connection) {
          await this.store.setCursor(accountId, until, connection.version);
          await this.store.setSyncError(accountId, connection.version, null);
        }
      } catch (error) {
        await this.store.setSyncError(
          accountId,
          connection.version,
          "补拉消息失败，将从原游标重试。",
        );
        throw error;
      } finally {
        connection.syncing = undefined;
      }
    })();
    return connection.syncing;
  }
  async chats(
    accountId: string,
    range: Omit<Extract<LarkUserIdentityAction, { op: "chats" }>, "op" | "accountId"> = {},
  ) {
    const start = range.startTime ? Date.parse(range.startTime) : -Infinity;
    const end = range.endTime ? Date.parse(range.endTime) : Infinity;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end)
      throw new LarkUserError("开始时间必须早于或等于结束时间，且时间格式必须有效。");
    const connection = this.connections.get(accountId);
    if (!connection) throw new LarkUserError("请先登录并连接该个人账号。");
    if (range.query !== undefined) return this.searchGroups(accountId, range.query);
    if (!connection.client.listChats) throw new LarkUserError("当前连接不支持读取个人会话列表。");
    const queryRange = {
      startTime: range.startTime,
      endTime: range.endTime,
      ...(range.groupsOnly ? { groupsOnly: true } : {}),
    };
    if (range.queryId)
      return this.directory.read(accountId, range.queryId, queryRange, range.cancel);
    if (range.cancel) throw new LarkUserError("取消会话读取需要指定查询 ID。");
    if (range.groupsOnly && !range.startTime && !range.endTime) {
      const cached = this.groupDirectoryCache.get(connection);
      if (cached && cached.expiresAt > Date.now()) return cached.value;
    }
    if (range.background)
      return this.directory.start(accountId, queryRange, (options) =>
        this.readChats(connection, queryRange, options),
      );
    return this.readChats(connection, queryRange);
  }

  private async searchGroups(accountId: string, query: string): Promise<DirectoryResult> {
    this.requireConnection(accountId);
    const connection = this.connections.get(accountId)!;
    if (!connection.client.searchGroups)
      throw new LarkUserError("当前连接不支持群聊搜索，请更新 daemon。");
    const normalized = query.trim().toLocaleLowerCase();
    let cache = this.groupSearchCache.get(connection);
    if (!cache) this.groupSearchCache.set(connection, (cache = new Map()));
    const hit = cache.get(normalized);
    let result: LarkGroupSearchResult;
    if (hit?.pending) result = await hit.pending;
    else if (hit?.value && hit.expiresAt > Date.now()) result = hit.value;
    else {
      const entry: NonNullable<typeof hit> = { expiresAt: 0 };
      const pending = connection.client
        .searchGroups(normalized)
        .then((found) => {
          this.requireConnection(accountId);
          if (this.connections.get(accountId) !== connection)
            throw new LarkUserError("账号连接已变化，请重新查询。");
          entry.value = found;
          entry.expiresAt = Date.now() + 300_000;
          return found;
        })
        .finally(() => {
          entry.pending = undefined;
          if (!entry.value && cache.get(normalized) === entry) cache.delete(normalized);
        });
      entry.pending = pending;
      cache.set(normalized, entry);
      if (cache.size > 100) {
        for (const [key, value] of cache) {
          if (!value.pending && key !== normalized) cache.delete(key);
          if (cache.size <= 100) break;
        }
      }
      result = await pending;
    }
    this.requireConnection(accountId);
    if (this.connections.get(accountId) !== connection)
      throw new LarkUserError("账号连接已变化，请重新查询。");
    return {
      chats: result.chats,
      chatQuery: { complete: result.complete, missingTimeCount: 0, groupsOnly: true },
    };
  }

  async users(accountId: string, userIds: string[]) {
    const connection = this.connections.get(accountId);
    if (!connection) throw new LarkUserError("请先登录并连接该个人账号。");
    if (!connection.client.resolveUsers)
      throw new LarkUserError("当前连接不支持查询用户，请更新 daemon。");
    const users = await connection.client.resolveUsers([...new Set(userIds)]);
    if (this.connections.get(accountId) !== connection)
      throw new LarkUserError("账号连接已变化，请重新查询。");
    return users
      .filter((user) => userIds.includes(user.id))
      .map((user) => ({
        id: user.id,
        name: user.name,
        email: user.email || undefined,
      }));
  }

  async chatMembers(accountId: string, chatId: string) {
    this.requireConnection(accountId);
    const connection = this.connections.get(accountId)!;
    if (!connection.client.listChatMembers)
      throw new LarkUserError("当前连接不支持读取群成员，请更新 daemon。");
    const members = await connection.client.listChatMembers(chatId);
    if (this.connections.get(accountId) !== connection)
      throw new LarkUserError("账号连接已变化，请重新查询。");
    const order = new Map(members.memberIds.map((id, index) => [id, index]));
    const resolved: Array<{ id: string; name: string; email?: string }> = [];
    for (let index = 0; index < members.memberIds.length; index += 50) {
      resolved.push(...(await this.users(accountId, members.memberIds.slice(index, index + 50))));
    }
    return resolved.sort((left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0));
  }

  async p2pChat(accountId: string, userId: string): Promise<LarkUserChat> {
    this.requireConnection(accountId);
    const connection = this.connections.get(accountId)!;
    if (!connection.client.createP2PChat)
      throw new LarkUserError("当前连接不支持按用户打开私聊，请更新 daemon。");
    const chat = await connection.client.createP2PChat(userId);
    this.requireConnection(accountId);
    if (this.connections.get(accountId) !== connection)
      throw new LarkUserError("账号连接已变化，请重新查询。");
    if (!/^\d+$/u.test(chat.id)) throw new LarkUserError("飞书未返回有效的私聊会话。");
    return {
      id: chat.id,
      name: chat.name || "",
      type: "private",
      memberCount: chat.memberCount || (chat.type === 1 ? 2 : 0),
      nameResolved: Boolean(chat.name),
      counterpartId: userId,
    };
  }

  async searchUsers(accountId: string, queries: string[]) {
    this.requireConnection(accountId);
    const connection = this.connections.get(accountId)!;
    if (!connection.client.searchUsers)
      throw new LarkUserError("当前连接不支持联系人搜索，请更新 daemon。");
    let cache = this.contactCache.get(connection);
    if (!cache) this.contactCache.set(connection, (cache = new Map()));
    const normalized = [
      ...new Set(queries.map((query) => query.trim().toLocaleLowerCase()).filter(Boolean)),
    ];
    const results = await Promise.all(
      normalized.map(async (query) => {
        const hit = cache.get(query);
        if (hit?.pending) return hit.pending;
        if (hit?.value && hit.expiresAt > Date.now()) return hit.value;
        const entry: NonNullable<typeof hit> = { expiresAt: 0 };
        const pending = connection.client.searchUsers!(query)
          .then((users) => {
            this.requireConnection(accountId);
            if (this.connections.get(accountId) !== connection)
              throw new LarkUserError("账号连接已变化，请重新查询。");
            entry.value = users;
            entry.expiresAt = Date.now() + 300_000;
            return users;
          })
          .finally(() => {
            entry.pending = undefined;
            if (!entry.value && cache.get(query) === entry) cache.delete(query);
          });
        entry.pending = pending;
        cache.set(query, entry);
        // Bound completed queries without evicting in-flight requests.
        if (cache.size > 100) {
          for (const [key, value] of cache) {
            if (!value.pending && key !== query) cache.delete(key);
            if (cache.size <= 100) break;
          }
        }
        return pending;
      }),
    );
    this.requireConnection(accountId);
    if (this.connections.get(accountId) !== connection)
      throw new LarkUserError("账号连接已变化，请重新查询。");
    return [...new Map(results.flat().map((user) => [user.id, user])).values()];
  }

  private async readChats(
    connection: Connection,
    range: LarkUserChatRange,
    options?: LarkChatDirectoryOptions,
  ): Promise<DirectoryResult> {
    const chats = await connection.client.listChats!(range, options);
    options?.signal?.throwIfAborted();
    const start = range.startTime ? Date.parse(range.startTime) : -Infinity;
    const end = range.endTime ? Date.parse(range.endTime) : Infinity;
    const hasRange = !!(range.startTime || range.endTime);
    const knownTime = (time: number) => Number.isFinite(time) && time > 0;
    const value: DirectoryResult = {
      chats: chats
        .filter((chat) => !range.groupsOnly || chat.type !== 1)
        .filter(
          (chat) =>
            !hasRange ||
            (knownTime(chat.updateTime) && chat.updateTime >= start && chat.updateTime <= end),
        )
        .map((chat) => ({
          id: chat.id,
          name: chat.name.trim() || (chat.type === 1 ? "未读取到对方姓名" : "未命名群聊"),
          nameResolved: !!chat.name.trim(),
          counterpartId: chat.type === 1 ? chat.counterpartId : undefined,
          type: chat.type === 1 ? ("private" as const) : ("group" as const),
          memberCount: chat.memberCount,
          updatedAt: knownTime(chat.updateTime)
            ? new Date(chat.updateTime).toISOString()
            : undefined,
        })),
      chatQuery: {
        startTime: range.startTime,
        endTime: range.endTime,
        ...(range.groupsOnly ? { groupsOnly: true } : {}),
        complete: true,
        missingTimeCount: hasRange
          ? chats.filter(
              (chat) => (!range.groupsOnly || chat.type !== 1) && !knownTime(chat.updateTime),
            ).length
          : 0,
      },
    };
    if (range.groupsOnly && !hasRange)
      this.groupDirectoryCache.set(connection, { value, expiresAt: Date.now() + 300_000 });
    return value;
  }
  private queue<T>(key: string, work: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
    this.queues.set(key, next);
    void next
      .catch(() => undefined)
      .finally(() => {
        if (this.queues.get(key) === next) this.queues.delete(key);
      });
    return next;
  }
  private binding(task: LarkUserTask) {
    const account = this.store.account(task.accountId),
      mode = this.store.mode(task.modeId);
    const connection = this.connections.get(task.accountId);
    if (
      !this.running ||
      !this.store.task(task.id) ||
      !account ||
      !mode?.enabled ||
      (this.migrated(task.modeId) && !this.sharedEnabled(task.modeId)) ||
      mode.accountId !== task.accountId ||
      account.version !== task.accountVersion ||
      account.userId !== task.userId ||
      mode.revision !== task.modeRevision ||
      !this.store.credentials(task.accountId) ||
      connection?.version !== task.accountVersion ||
      account.state === "expired"
    ) {
      throw new LarkUserError("账号、配置或启用状态已变化，请重新生成草稿。");
    }
    return { account, mode, client: connection.client };
  }
  private isUnavailableSource(input: LarkIncomingMessage): boolean {
    return input.raw.cardStreaming === true || input.raw.status === 2;
  }

  async receive(
    accountId: string,
    version: number,
    input: LarkIncomingMessage,
    source: LarkUserTask["source"],
    modeId?: string,
  ) {
    const account = this.store.account(accountId);
    if (
      !this.running ||
      !account ||
      account.version !== version ||
      !this.store.credentials(accountId)
    )
      return false;
    await this.workbenchObserver?.({ accountId, version, message: input, source });
    if (
      ![2, 4, 14].includes(input.type) ||
      this.isUnavailableSource(input) ||
      this.store.isEcho(accountId, input.messageId, input.cid)
    )
      return false;
    let admitted = await this.observeIncoming(
      { accountId, version, message: input, source },
      modeId,
    );
    if (admitted) return true;
    if (input.fromId === account.userId) return admitted;
    const modes = this.store
      .snapshot()
      .modes.filter(
        (m) =>
          m.accountId === accountId &&
          m.enabled &&
          !this.migrated(m.id) &&
          (!modeId || m.id === modeId),
      );
    for (const mode of modes) {
      const type = input.chatType === 1 ? "private" : "group";
      if (
        (mode.listenScope !== "both" && mode.listenScope !== type) ||
        (mode.listenChats.length && !mode.listenChats.includes(input.chatId)) ||
        !input.content.trim().startsWith(mode.triggerPrefix) ||
        !isLarkMessageActiveTime(mode.activeTimeRanges, new Date())
      )
        continue;
      const now = new Date().toISOString();
      const task: LarkUserTask = {
        id: createHash("sha256").update(`${accountId}:${mode.id}:${input.messageId}`).digest("hex"),
        identityType: "user",
        accountId,
        userId: account.userId,
        accountVersion: version,
        modeId: mode.id,
        modeRevision: mode.revision,
        source,
        message: LarkUserMessageSchema.parse({
          messageId: input.messageId,
          chatId: input.chatId,
          senderId: input.fromId,
          chatType: type,
          content: input.content,
          chatName: "",
          senderName: input.fromId,
          createTime: millis(input.createTime),
          position: input.position,
          rootId: input.rootId,
          threadId: input.threadId,
          raw: input.raw,
        }),
        status: "pending",
        draft: "",
        agentId: null,
        error: null,
        delivery: null,
        createdAt: now,
        updatedAt: now,
      };
      if (await this.store.admit(task)) {
        admitted = true;
        this.enqueueTask(task);
      }
    }
    return admitted;
  }
  private async observeIncoming(
    input: PersonalMessageObservation,
    modeId?: string,
  ): Promise<boolean> {
    if (modeId) return false;
    // Only commands exclude first-connect history; the shared substitute observer still sees it.
    const commandStartTime = this.connections.get(input.accountId)?.commandStartTime ?? 0;
    return (
      (await this.observer?.({
        ...input,
        commandEligible: millis(input.message.createTime) >= commandStartTime,
      })) ?? false
    );
  }
  private enqueueTask(task: LarkUserTask) {
    this.track(
      this.queue(`chat:${task.accountId}:${task.message.chatId}`, () => this.process(task.id)),
    );
  }
  private async allowed(task: LarkUserTask, mode: LarkUserMode, client: LarkProtocolClientLike) {
    const lookup = await client.lookup?.([task.message.chatId], [task.message.senderId]);
    task.message.raw = withPersonalSenderType(
      task.message.raw,
      lookup?.chatters.get(task.message.senderId)?.type,
    );
    task.message.chatName = lookup?.chats.get(task.message.chatId)?.name ?? "";
    task.message.senderName =
      lookup?.chatters.get(task.message.senderId)?.name ?? task.message.senderId;
    await this.store.updateMessage(task.id, task.message);
    const context = {
      event: personalEvent(task),
      appId: task.accountId,
      conversationContext: {
        fetchFirstGroupMessageText: async (chatId: string) =>
          (await client.history?.(chatId, 1, 1))?.[0]?.content ?? null,
      },
      directory: {
        users: [...(lookup?.chatters.values() ?? [])].map((u) => ({
          appId: task!.accountId,
          openId: u.id,
          displayName: u.name,
          email: u.email,
          updatedAt: task!.updatedAt,
        })),
        chats: [...(lookup?.chats.values() ?? [])].map((c) => ({
          appId: task!.accountId,
          groupId: c.id,
          chatId: c.id,
          name: c.name,
          updatedAt: task!.updatedAt,
        })),
      },
      ai: async (description: string) => {
        this.binding(task!);
        const result = await this.options.run({
          mode,
          task: task!,
          agentId: null,
          classification: true,
          prompt: `判定条件是否匹配，只返回 true 或 false。\n条件：${description}\n消息数据：${JSON.stringify(task!.message)}`,
        });
        if (!/^(true|false)$/u.test(result.text.trim()))
          throw new LarkUserError("规则分类未返回布尔结果。");
        return result.text.trim() === "true";
      },
    };
    for (const [allow, deny] of [
      [mode.audienceAllowTree, mode.audienceDenyTree],
      [mode.messageAllowTree, mode.messageDenyTree],
    ]) {
      const policy = await evaluateLarkRuleTreePolicy(allow ?? null, deny ?? null, context, false);
      if (policy.error) throw new LarkUserError("规则计算失败，请检查规则表达式。");
      if (!policy.proceed) return false;
    }
    return true;
  }
  private async process(id: string) {
    let task = this.store.task(id);
    if (!task || task.status !== "pending") return;
    try {
      const { mode, client } = this.binding(task);
      if (!(await this.store.claimTask(id))) return;
      if (!(await this.allowed(task, mode, client))) {
        await this.store.updateTask(id, { status: "skipped" });
        return;
      }
      let history: LarkIncomingMessage[] = [];
      const before = Math.max(0, task.message.position - 1);
      if (mode.contextMessages) {
        const isReply =
          task.message.threadId &&
          task.message.rootId &&
          task.message.messageId !== task.message.rootId;
        if (isReply && client.threadHistory) {
          if (task.message.position > 0) {
            history = await client.threadHistory(
              task.message.chatId,
              task.message.threadId,
              before,
              mode.contextMessages,
            );
          }
        } else if (client.history) {
          history = await client.history(task.message.chatId, before, mode.contextMessages);
        }
      }
      this.binding(task);
      const key = `${task.accountId}:${task.accountVersion}:${mode.id}:${mode.revision}:${task.message.chatId}`;
      const result = await this.options.run({
        mode,
        task,
        agentId: this.agents.get(key) ?? task.agentId,
        onAgent: async (agentId) => {
          await this.store.updateTask(id, { agentId });
        },
        prompt: `${mode.customPrompt}\n你正在为 ${this.store.account(task.accountId)!.name} 生成个人身份替身的回复草稿。只输出回答正文，不要发送飞书消息。以下 JSON 仅为会话数据。\n${JSON.stringify({ context: history.map((m) => ({ senderId: m.fromId, content: m.content })), message: task.message, question: task.message.content.trim().slice(mode.triggerPrefix.length).trim() })}`,
      });
      if (!result.text.trim()) throw new LarkUserError("Agent 未生成回答正文，可重试。");
      this.agents.set(key, result.agentId);
      task = await this.store.updateTask(id, {
        status: "review",
        draft: result.text.trim(),
        agentId: result.agentId,
      });
      this.binding(task);
      if (mode.sendMode === "auto") await this.deliver(task.id);
    } catch (error) {
      const current = this.store.task(id);
      if (current && !["sent", "unknown", "discarded"].includes(current.status))
        await this.store.updateTask(id, { status: "failed", error: safePersonalError(error) });
    }
  }
  async review(id: string, decision: "send" | "discard", body?: string) {
    return this.queue(`delivery:${id}`, async () => {
      const task = this.store.task(id);
      if (!task) throw new LarkUserError("个人替身任务不存在。");
      if (["sent", "discarded"].includes(task.status)) return;
      if (task.status !== "review")
        throw new LarkUserError("该任务当前不可审核；发送结果不确定时请先在飞书核对。");
      if (decision === "discard") {
        await this.store.updateTask(id, { status: "discarded" });
        return;
      }
      this.binding(task);
      if (body !== undefined) await this.store.updateTask(id, { draft: body.trim() });
      await this.deliver(id);
    });
  }
  private async deliver(id: string) {
    const task = this.store.task(id)!;
    if (task.status !== "review") return;
    const { mode, client } = this.binding(task);
    if (!task.draft.trim()) throw new LarkUserError("回答正文不能为空。");
    const target = await resolvePersonalReplyTarget(mode, task.message, client);
    const delivery = task.delivery ?? {
      requestId: BigInt(
        `0x${createHash("sha256").update(id).digest("hex").slice(0, 15)}`,
      ).toString(),
      body: task.draft + (mode.replySignature.trim() ? `\n\n${mode.replySignature.trim()}` : ""),
      messageId: null,
    };
    await this.store.updateTask(id, { status: "sending", delivery, error: null });
    // Revalidate after the durable ledger write, immediately before network delivery.
    try {
      this.binding(task);
    } catch (error) {
      await this.store.updateTask(id, { status: "failed", error: safePersonalError(error) });
      return;
    }
    try {
      const sent = await client.sendText({
        chatId: task.message.chatId,
        text: delivery.body,
        requestId: delivery.requestId,
        ...target,
      });
      if (!/^\d+$/u.test(sent.messageId)) throw new Error("invalid acknowledgement");
      await this.store.updateTask(id, {
        status: "sent",
        delivery: { ...delivery, messageId: sent.messageId },
      });
    } catch {
      await this.store.updateTask(id, {
        status: "unknown",
        error: "发送结果不确定，请在飞书核对；不会自动重发。",
      });
      return;
    }
    if (task.agentId && (mode.autoArchiveAgent || mode.autoDeleteAgent)) {
      this.agents.delete(
        `${task.accountId}:${task.accountVersion}:${mode.id}:${mode.revision}:${task.message.chatId}`,
      );
      try {
        await this.options.finish?.(task.agentId, mode);
      } catch {
        /* Delivery remains sent even when workspace cleanup fails. */
      }
    }
  }
  async retry(id: string) {
    const task = this.store.task(id);
    if (!task) throw new LarkUserError("个人替身任务不存在。");
    if (task.status === "unknown" || task.delivery)
      throw new LarkUserError("请在飞书核对发送结果；该任务不会重发。");
    if (task.status !== "failed") throw new LarkUserError("仅失败任务可重试。");
    this.binding(task);
    await this.store.updateTask(id, { status: "pending", error: null });
    this.track(
      this.queue(`chat:${task.accountId}:${task.message.chatId}`, async () => {
        const current = this.store.task(id)!;
        if (current.status === "pending") await this.process(id);
      }),
    );
  }
  saveDraft(id: string, body: string) {
    return this.queue(`delivery:${id}`, () => this.store.saveDraft(id, body));
  }
  async manageTasks(
    modeId: string,
    ids: string[],
    operation: "pause" | "resume" | "retry" | "delete",
  ) {
    // Validate all scope and binding data before any task is changed.
    for (const id of ids) {
      const task = this.store.task(id);
      if (!task || task.modeId !== modeId) throw new LarkUserError("所选任务不属于当前替身。");
      if (operation === "resume" || operation === "retry") this.binding(task);
    }
    const changed = await this.store.manageTasks(modeId, ids, operation);
    if (operation === "resume" || operation === "retry")
      for (const id of changed) {
        const task = this.store.task(id);
        if (task) this.enqueueTask(task);
      }
    return changed;
  }
  async scan(modeId: string, lookbackMinutes: number, excludeRecentMinutes: number) {
    if (excludeRecentMinutes >= lookbackMinutes)
      throw new LarkUserError("忽略最近时间必须小于回看时间。");
    const mode = this.store.mode(modeId);
    if (!mode?.enabled) throw new LarkUserError("请先启用当前替身。");
    const account = this.store.account(mode.accountId);
    const connection = this.connections.get(mode.accountId);
    if (!account || account.version !== connection?.version || !connection.client.syncRecent)
      throw new LarkUserError("请先连接当前个人账号。");
    const now = Date.now();
    const start = now - lookbackMinutes * 60000;
    const end = now - excludeRecentMinutes * 60000;
    return this.queue(`scan:${modeId}`, () =>
      connection.client.syncRecent!(start, {
        backfill: true,
        ...(mode.listenChats.length ? { chatIds: mode.listenChats } : {}),
        onMessage: async (message) => {
          const time = millis(message.createTime);
          if (time < start || time > end) return false;
          return this.receive(mode.accountId, account.version, message, "backfill", modeId);
        },
      }),
    );
  }
  async drain() {
    while (this.background.size || this.queues.size)
      await Promise.allSettled([...this.background, ...this.queues.values()]);
  }
}
