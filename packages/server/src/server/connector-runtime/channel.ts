import { z } from "zod";
import {
  ChannelCapabilitiesSchema,
  ChannelMessageSchema,
} from "@getpaseo/protocol/connector-runtime";
import type { InboxContext } from "@getpaseo/protocol/personal-inbox";

export interface ChannelTransport {
  capabilities: z.infer<typeof ChannelCapabilitiesSchema>;
  send(
    message: z.infer<typeof ChannelMessageSchema>,
    signal?: AbortSignal,
  ): Promise<{ status: "sent" | "unknown"; messageId?: string }>;
  file?(ref: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; mediaType: string }>;
  ask?(
    input: {
      id: string;
      chatId: string;
      threadId?: string;
      replyTo?: string;
      text: string;
      options: string[];
    },
    signal?: AbortSignal,
  ): Promise<{ answer: string }>;
}
/** One authenticated parent binding owns thread routing, file access and approval delivery. */
export function createConnectorChannel(options: {
  transport: ChannelTransport;
  context: InboxContext;
  authorize: (context: InboxContext) => boolean;
}) {
  const caps = ChannelCapabilitiesSchema.parse(options.transport.capabilities);
  if (caps.approvals !== "none" && !options.transport.ask)
    throw new Error("Channel approvals declared without transport");
  if (caps.filesIn && !options.transport.file)
    throw new Error("Channel files declared without reader");
  const guard = (signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (!options.authorize(options.context)) throw new Error("Channel access revoked");
  };
  return {
    capabilities: caps,
    async send(value: unknown, signal?: AbortSignal) {
      guard(signal);
      const message = ChannelMessageSchema.parse(value);
      if (message.text.length > caps.maxText) throw new Error("Channel text exceeds budget");
      if (message.threadId && !caps.threads) throw new Error("Channel threads unsupported");
      if (message.files?.length && !caps.filesOut)
        throw new Error("Channel outbound files unsupported");
      if (caps.replyOnly && !message.replyTo) throw new Error("Channel requires reply target");
      const receipt = await options.transport.send(message, signal);
      guard(signal);
      return z
        .discriminatedUnion("status", [
          z.object({ status: z.literal("sent"), messageId: z.string().min(1).max(256) }),
          z.object({
            status: z.literal("unknown"),
            messageId: z.string().min(1).max(256).optional(),
          }),
        ])
        .parse(receipt);
    },
    async file(ref: string, signal?: AbortSignal) {
      guard(signal);
      if (!caps.filesIn) throw new Error("Channel files unsupported");
      const result = await options.transport.file!(z.string().min(1).max(256).parse(ref), signal);
      guard(signal);
      if (!(result.bytes instanceof Uint8Array) || result.bytes.byteLength > 4 * 1024 * 1024)
        throw new Error("Channel file exceeds byte budget");
      return { bytes: result.bytes, mediaType: z.string().min(1).max(256).parse(result.mediaType) };
    },
    async ask(
      value: {
        id: string;
        chatId: string;
        threadId?: string;
        replyTo?: string;
        text: string;
        options: string[];
      },
      signal?: AbortSignal,
    ) {
      guard(signal);
      if (caps.approvals === "none") throw new Error("Channel approvals unsupported");
      if (value.threadId && !caps.threads) throw new Error("Channel threads unsupported");
      if (caps.replyOnly && !value.replyTo) throw new Error("Channel requires reply target");
      const input = z
        .object({
          id: z.string().min(1).max(256),
          chatId: z.string().min(1).max(256),
          threadId: z.string().min(1).max(256).optional(),
          replyTo: z.string().min(1).max(256).optional(),
          text: z.string().max(caps.maxText),
          options: z.array(z.string().min(1).max(1000)).min(1).max(20),
        })
        .parse(value);
      const answer = await options.transport.ask!(input, signal);
      guard(signal);
      if (!input.options.includes(answer.answer))
        throw new Error("Invalid Channel approval answer");
      return answer;
    },
  };
}

/**
 * The original Lark/WeCom channel transport a parent binding supplies. The generic Channel contract
 * must never mint a second transport: it only wraps one of these two original services.
 */
export interface OriginalChannelTransport extends ChannelTransport {
  kind: "lark" | "wecom";
  account: string;
}

/** Resolves the ORIGINAL Lark/WeCom transport for a source identity. */
export interface ConnectorChannelTransportFactory {
  resolve(input: {
    context: InboxContext;
    kind: "lark" | "wecom";
    account: string;
  }): OriginalChannelTransport | Promise<OriginalChannelTransport>;
}

export type ConnectorChannel = ReturnType<typeof createConnectorChannel>;

/** Production binding: routes the generic Channel contract through the existing Lark/WeCom original channels only. */
export function createConnectorChannelBinding(options: {
  context: InboxContext;
  authorize: (context: InboxContext) => boolean;
  factory: ConnectorChannelTransportFactory;
}): { channelFor(kind: string, account: string): Promise<ConnectorChannel> } {
  const allowed = new Set(["lark", "wecom"]);
  return {
    async channelFor(kind, account) {
      if (!allowed.has(kind))
        throw new Error("Channel must route through the original Lark/WeCom transport");
      if (!z.string().min(1).max(256).safeParse(account).success)
        throw new Error("Channel account is required");
      const transport = await options.factory.resolve({
        context: options.context,
        kind: kind as "lark" | "wecom",
        account,
      });
      if (!allowed.has(transport.kind) || transport.kind !== kind || transport.account !== account)
        throw new Error("Transport factory resolved a non-original channel");
      return createConnectorChannel({
        transport,
        context: options.context,
        authorize: options.authorize,
      });
    },
  };
}
