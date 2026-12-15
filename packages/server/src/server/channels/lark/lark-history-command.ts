import type { LarkCommandExecution } from "@getpaseo/protocol/channel/lark/command-types";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import pino from "pino";
import { z } from "zod";
import { writePrivateBinaryAtomic } from "../async-storage.js";
import { LarkChannelStore, type StoredLarkChannelConfig } from "./lark-channel-store.js";
import {
  readLarkInvocationContext,
  type LarkInvocationContext,
} from "./lark-invocation-context.js";
import {
  LarkInvocationHistoryReader,
  type LarkHistoryTransport,
  type LarkHistoryIndex,
  type LarkHistoryMessage,
  type LarkHistoryAttachment,
} from "./lark-invocation-history.js";
import {
  createLarkHistoryTransport,
  resolveLarkHistoryUserAccessToken,
} from "./lark-history-transport.js";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkCommandIdentityTransport } from "./lark-command-identity-transport.js";
import { LarkUserStore } from "./user-session/store.js";
import { LarkProtocolClient, type LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkUserCredentials } from "./user-session/types.js";
import { commandIdentity } from "./lark-command-config.js";
import type { personalCommandHistoryScope } from "./lark-command-personal-history.js";
import {
  createPersonalAgentHistoryTransport,
  resolvePersonalAgentHistoryScope,
} from "./lark-personal-agent-history.js";
import { readPersonalTaskHistoryTransport } from "./lark-personal-task-history.js";

const QuerySchema = z.object({
  paseoHome: z.string().min(1),
  invocationId: z.string().uuid(),
  agentId: z.string().min(1),
  agentIdentityCredential: z.string().max(2048).optional(),
  operation: z.enum(["index", "topic", "group", "message", "quote", "attachment"]),
  scope: z.enum(["topic", "group"]).optional(),
  threadId: z.string().min(1).max(256).optional(),
  startTime: z.number().int().nonnegative().optional(),
  endTime: z.number().int().nonnegative().optional(),
  messageId: z.string().min(1).max(256).optional(),
  key: z.string().min(1).max(512).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  cursor: z.string().max(8192).optional(),
});

export type LarkHistoryQuery = z.infer<typeof QuerySchema>;

export interface LarkHistoryCommandResult {
  context: LarkInvocationContext;
  index?: LarkHistoryIndex;
  message?: LarkHistoryMessage;
  attachment?: LarkHistoryAttachment & {
    messageId: string;
    path: string;
    sizeBytes: number;
  };
}

/** Local, read-only Lark API entry. Bot identity can only come from the invocation record. */
export async function runLocalLarkHistory(
  input: LarkHistoryQuery,
  transportFactory: (
    config: StoredLarkChannelConfig,
    userAccessToken?: string,
  ) => LarkHistoryTransport = createLarkHistoryTransport,
  personalClientFactory: (credentials: LarkUserCredentials) => LarkProtocolClientLike = (
    credentials,
  ) => new LarkProtocolClient({ credentials }),
): Promise<LarkHistoryCommandResult> {
  const query = QuerySchema.parse(input);
  const context = await readLarkInvocationContext(query);
  if (context.personalTask) {
    const history = await readPersonalTaskHistoryTransport(
      query.paseoHome,
      context,
      personalClientFactory,
    );
    try {
      const result = await readHistory(query, context, history.transport, history.defaultScope);
      await history.assertCurrent();
      return result;
    } finally {
      await history.close();
    }
  }
  if (context.personalCommandExecutionId)
    return readPersonalHistory(query, context, personalClientFactory);
  const store = await LarkChannelStore.open({
    paseoHome: query.paseoHome,
    logger: pino({ level: "silent" }),
  });
  const bots = store.getBots();
  const receiving = bots.find(
    (bot) =>
      bot.id === context.receivingBotId &&
      bot.config.appId === context.receivingAppId &&
      bot.config.enabled,
  );
  const history = bots.find(
    (bot) =>
      bot.id === context.historyBotId &&
      bot.config.appId === context.historyAppId &&
      bot.config.enabled,
  );
  if (!receiving || !history) {
    throw new Error("Lark invocation bot is unavailable; refusing unrelated bot fallback");
  }
  const transport =
    context.historyUserOpenId === undefined
      ? transportFactory(history.config)
      : transportFactory(
          history.config,
          await resolveLarkHistoryUserAccessToken(
            query.paseoHome,
            history,
            context.historyUserOpenId,
          ),
        );
  return readHistory(query, context, transport);
}

async function readPersonalHistory(
  query: LarkHistoryQuery,
  context: LarkInvocationContext,
  personalClientFactory: (credentials: LarkUserCredentials) => LarkProtocolClientLike,
): Promise<LarkHistoryCommandResult> {
  const commands = await LarkCommandStore.open(query.paseoHome);
  const execution = commands.getExecution(context.personalCommandExecutionId!);
  if (
    !execution ||
    execution.agentId !== query.agentId ||
    ["paused", "cancelled"].includes(execution.status) ||
    execution.messageId !== context.messageId ||
    execution.chatId !== context.chatId
  )
    throw new Error("个人历史调用对应的执行已失效");
  const selected = commandIdentity(execution.configurationSnapshot);
  if (selected.type !== "user") throw new Error("个人历史调用身份无效");
  const users = new LarkUserStore(query.paseoHome);
  await users.loadReadOnly();
  const credentials = users.credentials(selected.accountId);
  if (!credentials) throw new Error("个人账号已退出");
  const client = personalClientFactory(credentials);
  try {
    const identity = new LarkCommandIdentityTransport({
      store: commands,
      users,
      personal: {
        requireConnection: (accountId, version) => {
          const account = users.account(accountId);
          const current = users.credentials(accountId);
          if (
            !account ||
            !current ||
            ["expired", "disconnected"].includes(account.state) ||
            account.version !== version ||
            account.userId !== current.userId ||
            account.region !== current.region
          )
            throw new Error("个人账号身份或凭证已变更");
          return { account, client };
        },
      },
      paseoHome: query.paseoHome,
      logger: pino({ level: "silent" }),
      botConfig: () => null,
      botSend: async () => {
        throw new Error("只读历史不支持发送");
      },
    });
    const history = await identity.personalHistory(execution);
    assertPersonalHistoryScope(context, history.source, history.scope);
    const defaultScope = await resolvePersonalAgentHistoryScope(client, history.source);
    await assertPersonalHistoryCurrent(query, execution, users, selected.accountId);
    const result = await readHistory(
      query,
      context,
      createPersonalAgentHistoryTransport(client, history.source, () =>
        assertPersonalHistoryCurrent(query, execution, users, selected.accountId),
      ),
      defaultScope,
    );
    await assertPersonalHistoryCurrent(query, execution, users, selected.accountId);
    return result;
  } finally {
    await client.stop();
  }
}

function assertPersonalHistoryScope(
  context: LarkInvocationContext,
  source: LarkIncomingMessage,
  scope: ReturnType<typeof personalCommandHistoryScope>,
): void {
  const beforeTime = source.createTime < 1e12 ? source.createTime * 1000 : source.createTime;
  if (
    scope.threadId !== context.threadId ||
    scope.rootMessageId !== context.rootMessageId ||
    scope.parentMessageId !== (context.parentMessageId ?? null) ||
    beforeTime !== context.beforeTime ||
    context.historyAnchor ||
    context.quotedMessageId
  )
    throw new Error("个人历史范围与源消息不匹配");
}

async function assertPersonalHistoryCurrent(
  query: LarkHistoryQuery,
  execution: LarkCommandExecution,
  users: LarkUserStore,
  accountId: string,
): Promise<void> {
  // Re-read durable state after network awaits, without running daemon recovery.
  await users.loadReadOnly();
  const latest = await LarkCommandStore.open(query.paseoHome);
  const current = latest.get(execution.configId);
  const currentExecution = latest.getExecution(execution.id);
  const account = users.account(accountId);
  const currentCredentials = users.credentials(accountId);
  const snapshot = execution.identity;
  if (!snapshot) throw new Error("个人指令身份快照不可用");
  if (
    !current?.enabled ||
    current.updatedAt !== execution.configurationSnapshot.updatedAt ||
    currentExecution?.agentId !== query.agentId ||
    ["paused", "cancelled"].includes(currentExecution.status) ||
    !currentCredentials ||
    !account ||
    ["expired", "disconnected"].includes(account.state) ||
    account.userId !== currentCredentials.userId ||
    account.region !== currentCredentials.region ||
    account.version !== snapshot.readAccountVersion ||
    account.userId !== snapshot.readUserId ||
    account.region !== snapshot.readRegion
  )
    throw new Error("个人历史读取期间身份已变更");
}

async function readHistory(
  query: LarkHistoryQuery,
  context: LarkInvocationContext,
  transport: LarkHistoryTransport,
  defaultScope?: "group" | "topic",
): Promise<LarkHistoryCommandResult> {
  let scope = query.scope ?? defaultScope ?? (context.historyScope === "chat" ? "group" : "topic");
  if (query.operation === "group" || query.operation === "topic") scope = query.operation;
  const reader = new LarkInvocationHistoryReader(context, transport, {
    scope,
    threadId: query.threadId,
    startTime: query.startTime,
    endTime: query.endTime,
  });
  switch (query.operation) {
    case "index":
    case "topic":
    case "group":
      return { context, index: await reader.index({ limit: query.limit, cursor: query.cursor }) };
    case "quote":
      return { context, message: await reader.quote() };
    case "message":
      if (!query.messageId) throw new Error("Lark message ID is required");
      return { context, message: await reader.message(query.messageId) };
    case "attachment": {
      if (!query.messageId || !query.key)
        throw new Error("Lark message ID and attachment key are required");
      const resource = await reader.attachment(query.messageId, query.key);
      const filePath = path.join(
        query.paseoHome,
        "cache",
        "lark-history",
        context.invocationId,
        `${randomUUID()}${safeExtension(resource.attachment.name)}`,
      );
      await writePrivateBinaryAtomic(filePath, resource.bytes);
      return {
        context,
        attachment: {
          ...resource.attachment,
          messageId: query.messageId,
          path: filePath,
          sizeBytes: resource.bytes.byteLength,
        },
      };
    }
  }
}

function safeExtension(name: string | null): string {
  const extension = name ? path.extname(name) : "";
  return /^\.[a-z0-9]{1,12}$/iu.test(extension) ? extension : ".bin";
}
