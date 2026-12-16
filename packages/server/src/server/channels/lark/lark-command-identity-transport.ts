import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { Readable } from "node:stream";
import type pino from "pino";
import type {
  LarkCommandConfig,
  LarkCommandExecution,
} from "@getpaseo/protocol/channel/lark/command-types";
import type {
  LarkTaskIdentitySnapshot,
  LarkTaskIdentityDelivery,
} from "@getpaseo/protocol/channel/lark/task-identity";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkCommandStore } from "./lark-command-store.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import type { LarkUserStore } from "./user-session/store.js";
import type { LarkUserRuntime } from "./user-session/runtime.js";
import type { PromptAdmission } from "../../agent/prompt-admission.js";
import type { PreparedLarkSourceAttachments } from "./lark-source-attachments.js";
import { commandIdentity } from "./lark-command-config.js";
import { personalCommandHuman } from "./lark-user-command-source.js";
import {
  createPersonalAgentHistoryTransport,
  resolvePersonalAgentHistoryScope,
} from "./lark-personal-agent-history.js";
import { writePrivateBinaryAtomic } from "../async-storage.js";
import { resolvePersonalReplyTarget } from "./user-session/reply-target.js";
import { larkCommandReplyText, personalCommandReplyInput } from "./lark-command-reply-mention.js";
import { extractLarkReplyMentionDirective } from "./lark-reply-mention.js";
import { larkBotCredentialFingerprint } from "./lark-bot-permission-binding.js";
import type { LarkCommandDeliveryObserver } from "./lark-command-delivery-bindings.js";
import {
  createPersonalCommandHistoryTransport,
  validatePersonalCommandHistoryScope,
} from "./lark-command-personal-history.js";

type CommandAuthority = Pick<
  LarkCommandExecution,
  "identity" | "senderOpenId" | "chatId" | "messageId" | "configurationSnapshot"
>;
/** 发送后核对：网关返回 ID 不等于消息可见，读回历史确认，给网关留一点最终一致的时间。 */
const CONFIRM_DELIVERY_ATTEMPTS = 5;
const CONFIRM_DELIVERY_RETRY_MS = 300;
async function readCommandResource(stream: Readable, budget: { total: number }): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  const timer = setTimeout(() => stream.destroy(new Error("个人附件读取超时")), 15_000);
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      budget.total += bytes.length;
      if (size > 20 * 1024 * 1024 || budget.total > 40 * 1024 * 1024)
        throw new Error("附件超过读取上限");
      chunks.push(bytes);
    }
  } finally {
    clearTimeout(timer);
    stream.destroy();
  }
  if (!size) throw new Error("附件内容为空");
  return Buffer.concat(chunks);
}
function commandImageMime(type: string, bytes: Buffer): string | undefined {
  if (type !== "image") return undefined;
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216) return "image/jpeg";
  throw new Error("个人图片格式不支持");
}
export class LarkCommandIdentityTransport {
  constructor(
    private readonly options: {
      store: LarkCommandStore;
      users: LarkUserStore;
      personal: Pick<LarkUserRuntime, "requireConnection">;
      paseoHome: string;
      logger: pino.Logger;
      botConfig: (botId: string) => StoredLarkChannelConfig | null;
      botSend: (
        execution: LarkCommandExecution,
        event: NormalizedLarkMessageEvent,
        text: string,
        admission: PromptAdmission,
        observer: LarkCommandDeliveryObserver,
      ) => Promise<string | null>;
      botAttachments?: (
        execution: LarkCommandExecution,
        event: NormalizedLarkMessageEvent,
      ) => Promise<PreparedLarkSourceAttachments>;
    },
  ) {}
  capture(config: LarkCommandConfig): LarkTaskIdentitySnapshot {
    const identity = commandIdentity(config);
    const base = {
      read: identity,
      reply: identity,
      configUpdatedAt: createHash("sha256").update(JSON.stringify(config)).digest("hex"),
    };
    if (identity.type === "bot") {
      const bot = this.options.botConfig(identity.botId);
      if (!bot?.enabled) throw new Error("指令任务机器人不可用");
      const fingerprint = larkBotCredentialFingerprint(bot);
      return {
        ...base,
        readBotCredentialFingerprint: fingerprint,
        replyBotCredentialFingerprint: fingerprint,
      };
    }
    const { account } = this.options.personal.requireConnection(identity.accountId);
    return {
      ...base,
      readAccountVersion: account.version,
      replyAccountVersion: account.version,
      readUserId: account.userId,
      replyUserId: account.userId,
      readRegion: account.region,
      replyRegion: account.region,
    };
  }
  private userConnection(execution: CommandAuthority) {
    const selected = commandIdentity(execution.configurationSnapshot);
    const snapshot = execution.identity;
    if (
      selected.type !== "user" ||
      !snapshot ||
      snapshot.read.type !== "user" ||
      snapshot.reply.type !== "user" ||
      snapshot.read.accountId !== selected.accountId ||
      snapshot.reply.accountId !== selected.accountId ||
      !snapshot.readAccountVersion ||
      snapshot.readAccountVersion !== snapshot.replyAccountVersion ||
      !snapshot.readUserId ||
      snapshot.readUserId !== snapshot.replyUserId ||
      execution.senderOpenId !== snapshot.readUserId ||
      !snapshot.readRegion ||
      snapshot.readRegion !== snapshot.replyRegion
    )
      throw new Error("用户指令身份快照不匹配");
    const connection = this.options.personal.requireConnection(
      selected.accountId,
      snapshot.readAccountVersion,
    );
    if (
      connection.account.userId !== snapshot.readUserId ||
      connection.account.region !== snapshot.readRegion
    )
      throw new Error("个人账号身份已变更");
    return { ...connection, accountId: selected.accountId };
  }
  async verify(execution: CommandAuthority) {
    const selected = commandIdentity(execution.configurationSnapshot);
    if (selected.type === "bot") {
      const config = this.options.botConfig(selected.botId);
      const snapshot = execution.identity;
      if (
        !config?.enabled ||
        !snapshot ||
        snapshot.read.type !== "bot" ||
        snapshot.reply.type !== "bot" ||
        snapshot.read.botId !== selected.botId ||
        snapshot.reply.botId !== selected.botId ||
        snapshot.readBotCredentialFingerprint !== larkBotCredentialFingerprint(config) ||
        snapshot.replyBotCredentialFingerprint !== snapshot.readBotCredentialFingerprint
      )
        throw new Error("指令任务机器人凭证已变更");
      return;
    }
    await this.personalSource(execution);
  }
  private async personalSource(execution: CommandAuthority) {
    const { client } = this.userConnection(execution);
    if (!client.messagesByIds) throw new Error("个人协议源消息校验不可用");
    const messages = await client.messagesByIds([execution.messageId]);
    const source = messages.find((message) => message.messageId === execution.messageId);
    if (
      !source ||
      source.chatId !== execution.chatId ||
      !source.fromId ||
      source.fromId !== execution.identity!.readUserId ||
      !personalCommandHuman(source.raw) ||
      source.raw.status === 2 ||
      source.raw.cardStreaming ||
      ![2, 4, 14].includes(source.type)
    )
      throw new Error("用户指令源消息不是该账号本人发送或已失效");
    this.userConnection(execution);
    return source;
  }
  async personalHistory(execution: LarkCommandExecution) {
    const assertActive = () => {
      const config = this.options.store.get(execution.configId);
      if (!config?.enabled || config.updatedAt !== execution.configurationSnapshot.updatedAt)
        throw new Error("指令配置已变更或不可用");
      return this.userConnection(execution);
    };
    const { client } = assertActive();
    const source = await this.personalSource(execution);
    const scope = validatePersonalCommandHistoryScope(source, execution);
    const defaultScope = await resolvePersonalAgentHistoryScope(client, source);
    assertActive();
    return {
      source,
      scope,
      defaultScope,
      agentTransport:
        client.groupHistoryPage && client.threadHistoryPage
          ? createPersonalAgentHistoryTransport(client, source, () => {
              assertActive();
            })
          : undefined,
      transport: createPersonalCommandHistoryTransport(
        client,
        source,
        () => {
          if (assertActive().client !== client) throw new Error("个人账号连接已变更");
        },
        scope,
      ),
    };
  }
  isEcho(accountId: string, messageId: string, cid: string) {
    return (
      this.options.users.isEcho(accountId, messageId, cid) ||
      this.options.store
        .listExecutions({ identity: { type: "user", accountId } })
        .some(
          (execution) =>
            execution.identityDelivery?.messageId === messageId ||
            Boolean(cid && execution.identityDelivery?.requestId === cid),
        )
    );
  }
  async replyUsage(
    accountId: string,
    version: number,
    event: NormalizedLarkMessageEvent,
    text: string,
  ) {
    const { account, client } = this.options.personal.requireConnection(accountId, version);
    if (!event.openId || event.openId !== account.userId) return null;
    const requestId = randomUUID();
    await this.options.users.recordCommandEcho(accountId, requestId);
    this.options.personal.requireConnection(accountId, version);
    const sent = await client.sendText({ chatId: event.chatId, text, requestId });
    await this.options.users.recordCommandEcho(accountId, requestId, sent.messageId);
    return sent.messageId;
  }
  async reply(
    execution: LarkCommandExecution,
    event: NormalizedLarkMessageEvent,
    text: string,
    admission: PromptAdmission,
  ): Promise<string | null> {
    const source =
      commandIdentity(execution.configurationSnapshot).type === "user"
        ? await admission.wait(this.personalSource(execution))
        : (await admission.wait(this.verify(execution)), undefined);
    admission.assertActive();
    const previous = this.options.store.getExecution(execution.id)?.identityDelivery;
    if (previous) throw new Error("投递结果已记录，请核对结果；不会自动重发。");
    if (commandIdentity(execution.configurationSnapshot).type === "bot") {
      const directive = extractLarkReplyMentionDirective(text);
      const replyText = larkCommandReplyText(execution.configurationSnapshot, directive.text);
      text = directive.mentionUser ? replyText : `<!-- paseo:lark-route=none -->${replyText}`;
      const delivery: LarkTaskIdentityDelivery = {
        requestId: randomUUID(),
        chatId: event.chatId,
        body: replyText,
        status: "sending" as const,
      };
      const stored = await this.options.store.updateExecution(
        execution.id,
        { identityDelivery: delivery },
        new Date().toISOString(),
      );
      if (!stored) throw new Error("指令执行已删除");
      let started = false;
      let receivedMessageId: string | undefined;
      const persist = (status: "sending" | "sent" | "unknown" | "discarded") =>
        this.options.store.updateExecution(
          execution.id,
          {
            identityDelivery: {
              ...delivery,
              status,
              ...(receivedMessageId ? { messageId: receivedMessageId } : {}),
              ...(["unknown", "discarded"].includes(status)
                ? {
                    error: started ? "发送结果待核对；不会自动重发。" : "发送未开始，已丢弃。",
                  }
                : {}),
            },
          },
          new Date().toISOString(),
        );
      const aborted = () => {
        void persist(started ? "unknown" : "discarded").catch((error) =>
          this.options.logger.warn(
            { err: error },
            "Command cancellation receipt persistence failed",
          ),
        );
      };
      admission.signal.addEventListener("abort", aborted, { once: true });
      try {
        await admission.wait(this.verify(execution));
        admission.assertActive();
        const messageId = await this.options.botSend(stored, event, text, admission, {
          started: async (requestId) => {
            admission.assertActive();
            if (started) return;
            delivery.requestId = requestId;
            await persist("sending");
            admission.assertActive();
          },
          sending: () => {
            started = true;
          },
          received: async (receivedId) => {
            receivedMessageId ??= receivedId;
            await persist(admission.signal.aborted ? "unknown" : "sending");
          },
        });
        admission.assertActive();
        if (!messageId) throw new Error("机器人发送结果待核对");
        receivedMessageId ??= messageId;
        await persist("sent");
        return messageId;
      } catch (error) {
        await persist(started ? "unknown" : "discarded");
        throw error;
      } finally {
        admission.signal.removeEventListener("abort", aborted);
      }
    }
    const { client } = this.userConnection(execution);
    const config = execution.configurationSnapshot;
    const replyTarget = await admission.wait(
      resolvePersonalReplyTarget(
        { replyMode: config.replyMode ?? "direct" },
        {
          messageId: event.messageId,
          chatId: event.chatId,
          chatType: source!.chatType === 1 ? "private" : "group",
          rootId: event.rootMessageId ?? "",
          threadId: event.threadId ?? "",
          raw: event.rawMessage ?? source!.raw,
        },
        client,
      ),
    );
    const replyInput = personalCommandReplyInput(execution, event.text, text);
    this.logPersonalReplyTarget(event, replyTarget);
    const delivery = {
      requestId: randomUUID(),
      chatId: event.chatId,
      body: replyInput.text,
      status: "sending" as const,
    };
    const stored = await this.options.store.updateExecution(
      execution.id,
      { identityDelivery: delivery },
      new Date().toISOString(),
    );
    if (!stored) throw new Error("指令执行已删除");
    try {
      const selected = commandIdentity(execution.configurationSnapshot);
      if (selected.type !== "user") throw new Error("用户指令身份无效");
      await this.options.users.recordCommandEcho(selected.accountId, delivery.requestId);
      // Fence credentials synchronously after the durable write and immediately before send.
      admission.assertActive();
      this.userConnection(execution);
      const sent = await admission.wait(
        client.sendText({
          chatId: event.chatId,
          ...replyInput,
          requestId: delivery.requestId,
          ...replyTarget,
        }),
      );
      await this.confirmPersonalDelivery(client, sent.messageId);
      await this.options.users.recordCommandEcho(
        selected.accountId,
        delivery.requestId,
        sent.messageId,
      );
      await this.options.store.updateExecution(
        execution.id,
        { identityDelivery: { ...delivery, status: "sent", messageId: sent.messageId } },
        new Date().toISOString(),
      );
      return sent.messageId;
    } catch (error) {
      await this.options.store.updateExecution(
        execution.id,
        {
          identityDelivery: {
            ...delivery,
            status: "unknown",
            error: `发送结果待核对；不会自动重发。${error instanceof Error ? error.message : String(error)}`,
          },
        },
        new Date().toISOString(),
      );
      throw error;
    }
  }

  /** 把解析出的投递目标留在日志里，消息“发出去了但看不到”时才有据可查。 */
  private logPersonalReplyTarget(
    event: NormalizedLarkMessageEvent,
    replyTarget: { rootId?: string; quote?: boolean; threadChat?: boolean },
  ): void {
    this.options.logger.info(
      {
        chatId: event.chatId,
        sourceMessageId: event.messageId,
        rootId: replyTarget.rootId ?? null,
        quote: replyTarget.quote ?? false,
        threadChat: replyTarget.threadChat ?? false,
      },
      "个人指令回复目标已解析",
    );
  }

  /**
   * 飞书网关会为消息返回 ID，但不保证消息挂在了会被渲染的位置：话题群里如果线程归属不对，
   * 消息会落进话题视图不展示的容器。发送后用可读历史反查，查不到就不算 sent。
   */
  private async confirmPersonalDelivery(
    client: { messagesByIds?: (messageIds: string[]) => Promise<{ messageId: string }[]> },
    messageId: string,
  ): Promise<void> {
    if (!client.messagesByIds) return;
    for (let attempt = 0; attempt < CONFIRM_DELIVERY_ATTEMPTS; attempt += 1) {
      const found = await client.messagesByIds([messageId]).catch(() => []);
      if (found.some((message) => message.messageId === messageId)) return;
      await new Promise((resolve) => setTimeout(resolve, CONFIRM_DELIVERY_RETRY_MS));
    }
    throw new Error(
      `发送后核对失败：飞书返回消息 ID ${messageId}，但该消息不在可读历史中，可能未挂到可见话题`,
    );
  }
  async attachments(
    execution: LarkCommandExecution,
    event: NormalizedLarkMessageEvent,
  ): Promise<PreparedLarkSourceAttachments> {
    await this.verify(execution);
    if (commandIdentity(execution.configurationSnapshot).type === "bot") {
      if (!this.options.botAttachments) throw new Error("机器人附件读取不可用");
      return this.options.botAttachments(execution, event);
    }
    const result: PreparedLarkSourceAttachments = {
      event,
      attachments: [],
      images: [],
      uploadedImages: [],
      statuses: [],
    };
    if ((event.resources?.length ?? 0) > 16) throw new Error("附件超过 16 个读取上限");
    const budget = { total: 0 };
    for (const resource of event.resources ?? []) {
      try {
        const { client, accountId } = this.userConnection(execution);
        if (!client.downloadResource) throw new Error("个人协议附件读取不可用");
        const stream = await client.downloadResource({
          messageId: event.messageId,
          key: resource.key,
          type: resource.type === "image" ? "image" : "file",
        });
        const bytes = await readCommandResource(stream, budget);
        this.userConnection(execution);
        const mimeType = commandImageMime(resource.type, bytes);
        const filePath = path.join(
          this.options.paseoHome,
          "uploads",
          "lark-command",
          createHash("sha256")
            .update(`${accountId}:${event.messageId}:${resource.key}`)
            .digest("hex"),
          path.basename(resource.name).replace(/[\\/:*?"<>|\p{Cc}]/gu, "_") || "attachment.bin",
        );
        await writePrivateBinaryAtomic(filePath, bytes);
        result.attachments.push({
          type: resource.type,
          path: filePath,
          ...(mimeType ? { mimeType } : {}),
        });
        if (mimeType) {
          result.images.push({ type: "image", data: bytes.toString("base64"), mimeType });
          result.uploadedImages.push({
            id: path.basename(path.dirname(filePath)),
            path: filePath,
            fileName: path.basename(filePath),
            mimeType,
            size: bytes.length,
          });
        }
        result.statuses.push({ type: resource.type, key: resource.key, status: "downloaded" });
      } catch {
        result.statuses.push({
          type: resource.type,
          key: resource.key,
          status: "failed",
          error: "个人账号附件读取失败，请确认登录状态与资源权限。",
        });
      }
    }
    return result;
  }
}
