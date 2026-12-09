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

const QuerySchema = z.object({
  paseoHome: z.string().min(1),
  invocationId: z.string().uuid(),
  agentId: z.string().min(1),
  agentIdentityCredential: z.string().max(2048).optional(),
  operation: z.enum(["index", "message", "quote", "attachment"]),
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
): Promise<LarkHistoryCommandResult> {
  const query = QuerySchema.parse(input);
  const context = await readLarkInvocationContext(query);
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
  const reader = new LarkInvocationHistoryReader(context, transport);
  switch (query.operation) {
    case "index":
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
