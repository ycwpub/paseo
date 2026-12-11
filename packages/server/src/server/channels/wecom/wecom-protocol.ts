import { z } from "zod";

/**
 * B13 企业微信智能机器人（aibot）官方长连接协议常量与 frame 校验。
 *
 * 协议依据：企业微信官方长连接文档（wss://openws.work.weixin.qq.com，2026-10-10 更新）
 * 与官方 SDK `@wecom/aibot-node-sdk` 1.0.7。frame 为 cmd / headers.req_id / body /
 * errcode / errmsg。秘密（bot_id/secret）只保存在 Host 的私有凭据存储，不进入协议层。
 */

export const WECOM_ENDPOINT = "wss://openws.work.weixin.qq.com";

/** 流式文本上限（UTF-8 字节）。 */
export const WECOM_STREAM_MAX_UTF8_BYTES = 20_480;
/** 卡片更新/欢迎语发送期限。 */
export const WECOM_CARD_TIMEOUT_MS = 5_000;
/** 鉴权与 ACK 期限。 */
export const WECOM_AUTH_TIMEOUT_MS = 10_000;
export const WECOM_ACK_TIMEOUT_MS = 10_000;
/** 心跳间隔与最大漏 pong 次数。 */
export const WECOM_HEARTBEAT_INTERVAL_MS = 30_000;
export const WECOM_MAX_MISSED_PONGS = 2;
/** 最大重连次数；替换/鉴权失败直接终止。 */
export const WECOM_MAX_RECONNECTS = 10;

export const WECOM_COMMANDS = [
  "aibot_subscribe",
  "aibot_msg_callback",
  "aibot_event_callback",
  "aibot_respond_msg",
  "aibot_send_msg",
  "aibot_respond_update_msg",
  "event",
  "msg",
  "respond_msg",
  "send_msg",
  "respond_update_msg",
  "ping",
  "pong",
] as const;

export type WecomCommand = (typeof WECOM_COMMANDS)[number];

export interface WecomFrame {
  cmd?: string;
  headers: { req_id: string; [key: string]: unknown };
  body: Record<string, unknown>;
  errcode?: number;
  errmsg?: string;
}

export const WecomFrameSchema = z
  .object({
    cmd: z.string().min(1).optional(),
    headers: z.object({ req_id: z.string().min(1) }).catchall(z.unknown()),
    body: z.record(z.string(), z.unknown()).default({}),
    errcode: z.number().int().optional(),
    errmsg: z.string().optional(),
  })
  .refine((frame) => Boolean(frame.cmd) || frame.errcode !== undefined);

export type ParsedWecomFrame = z.infer<typeof WecomFrameSchema>;

export function parseWecomFrame(raw: unknown): ParsedWecomFrame | null {
  const result = WecomFrameSchema.safeParse(raw);
  return result.success ? result.data : null;
}

export function isWecomSubscribeRequest(frame: ParsedWecomFrame): boolean {
  return frame.cmd === "aibot_subscribe";
}

export function isWecomInboundMessage(frame: ParsedWecomFrame): boolean {
  return ["msg", "event", "aibot_msg_callback", "aibot_event_callback"].includes(frame.cmd ?? "");
}

export function isWecomSubscribeSuccess(frame: ParsedWecomFrame, expectedReqId?: string): boolean {
  return (
    frame.errcode === 0 &&
    (expectedReqId !== undefined
      ? frame.headers.req_id === expectedReqId && (!frame.cmd || frame.cmd === "aibot_subscribe")
      : frame.cmd === "aibot_subscribe")
  );
}

/** UTF-8 字节长度（用于流式文本上限校验）。 */
export function wecomUtf8ByteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

export function wecomStreamExceedsLimit(text: string): boolean {
  return wecomUtf8ByteLength(text) > WECOM_STREAM_MAX_UTF8_BYTES;
}

/**
 * 卡片事件校验：body 必须携带 aibotid、task_id、event_key 三者，缺一视为非法，
 * 不能仅凭 task_id 就放行。
 */
export function validateWecomCardEvent(body: Record<string, unknown>): boolean {
  return (
    typeof body.aibotid === "string" &&
    body.aibotid.length > 0 &&
    typeof body.task_id === "string" &&
    body.task_id.length > 0 &&
    typeof body.event_key === "string" &&
    body.event_key.length > 0
  );
}

/**
 * 会话键：单聊用 from.userid，群聊用 chatid。返回 null 表示无法确定会话（非法）。
 */
export function resolveWecomConversationKey(body: Record<string, unknown>): string | null {
  const chatid = body.chatid;
  if (typeof chatid === "string" && chatid.length > 0) {
    return chatid;
  }
  const from = body.from;
  if (from && typeof from === "object" && !Array.isArray(from)) {
    const userId = (from as Record<string, unknown>).userid;
    if (typeof userId === "string" && userId.length > 0) {
      return userId;
    }
  }
  return null;
}

/** 消息去重 ID：官方以 msgid 为准。 */
export function resolveWecomMessageId(body: Record<string, unknown>): string | null {
  const msgid = body.msgid;
  return typeof msgid === "string" && msgid.length > 0 ? msgid : null;
}
