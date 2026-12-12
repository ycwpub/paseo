import * as lark from "@larksuiteoapi/node-sdk";
import { z } from "zod";
import type { LarkChannelStore } from "../lark-channel-store.js";
import type { LarkChannelClientAdapter } from "../lark-client-adapter.js";
import { createLarkSdkHttp } from "../lark-sdk-http.js";
import { createLarkSdkLogger } from "../lark-sdk-logger.js";
import {
  NativeLarkRejected,
  type NativeWorkbenchLarkDependencies,
} from "./native-notifications.js";

/** Direct-user and chat delivery use bot authority, never a generic webhook or user token. */
export function createNativeWorkbenchLarkClient(
  store: LarkChannelStore,
  adapter: LarkChannelClientAdapter,
): Pick<NativeWorkbenchLarkDependencies, "send" | "patch" | "appOwner"> {
  const client = (botId: string) => {
    const config = store.getBot(botId)?.config;
    if (!config?.enabled || !config.appId || !config.appSecret)
      throw new NativeLarkRejected("Bot unavailable");
    return new lark.Client({
      appId: config.appId,
      appSecret: config.appSecret,
      appType: lark.AppType.SelfBuild,
      domain: config.domain === "lark" ? lark.Domain.Lark : lark.Domain.Feishu,
      logger: createLarkSdkLogger(),
      httpInstance: createLarkSdkHttp({
        request: (options) => lark.defaultHttpInstance.request({ ...options, timeout: 8000 }),
      }),
    });
  };
  return {
    async send(target, card, uuid) {
      const response: unknown = await client(target.botId).request({
        method: "POST",
        url: "/open-apis/im/v1/messages",
        params: { receive_id_type: target.receiveIdType },
        data: {
          receive_id: target.receiveId,
          msg_type: "interactive",
          content: JSON.stringify(card),
          uuid,
        },
        timeout: 8000,
      });
      const status = z.object({ code: z.number().optional() }).parse(response);
      if (status.code && status.code !== 0)
        throw new NativeLarkRejected("Lark explicitly rejected the message");
      const result = z
        .object({
          data: z
            .object({ message_id: z.string().optional(), chat_id: z.string().optional() })
            .optional(),
        })
        .parse(response);
      if (!result.data?.message_id || !result.data.chat_id)
        throw new Error("Missing delivery acknowledgement");
      return { messageId: result.data.message_id, chatId: result.data.chat_id };
    },
    async patch(target, messageId, card) {
      const config = store.getBot(target.botId)?.config;
      if (!config?.enabled || !adapter.patchCard) throw new Error("Bot card updates unavailable");
      await adapter.patchCard(config, messageId, card, AbortSignal.timeout(8000));
    },
    async appOwner(botId) {
      const config = store.getBot(botId)?.config;
      if (!config?.appId) return null;
      try {
        const response: unknown = await client(botId).request({
          method: "GET",
          url: `/open-apis/application/v6/applications/${encodeURIComponent(config.appId)}`,
          params: { lang: "zh_cn", user_id_type: "open_id" },
          timeout: 8000,
        });
        const result = z
          .object({
            code: z.number().optional(),
            data: z
              .object({
                app: z
                  .object({ owner: z.object({ owner_id: z.string().optional() }).optional() })
                  .optional(),
              })
              .optional(),
          })
          .parse(response);
        const owner = result.code ? null : result.data?.app?.owner?.owner_id;
        return owner?.startsWith("ou_") ? owner : null;
      } catch {
        return null;
      }
    },
  };
}
