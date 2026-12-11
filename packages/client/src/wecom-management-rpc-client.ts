import {
  WecomChannelManageRequestSchema,
  WecomChannelManageResponseSchema,
  WecomManagementSnapshotSchema,
  type WecomManagementOperation,
  type WecomManagementSnapshot,
  type WecomBotApplication,
  type SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export class WecomManagementRpcClient {
  constructor(
    private readonly send: FeatureRpcRequest,
    private readonly supported: () => boolean,
    private readonly subscribe: (handler: (message: SessionOutboundMessage) => void) => () => void,
  ) {}

  async manage(
    operation: WecomManagementOperation,
    onLateApplication?: (application: WecomBotApplication) => void,
  ): Promise<WecomManagementSnapshot> {
    if (!this.supported()) throw new Error("Host does not support wecomChannelManagement");
    const requestId = crypto.randomUUID();
    const message = WecomChannelManageRequestSchema.parse({
      type: "channel.wecom.manage.request",
      requestId,
      operation,
    });
    const timeout = ["apply", "application"].includes(operation.action) ? 10_000 : 30_000;
    const started = Date.now();
    let timedOut = false;
    let cleanup = () => {};
    if (operation.action === "apply") {
      const stop = this.subscribe((response) => {
        if (
          !timedOut ||
          response.type !== "channel.wecom.manage.response" ||
          response.payload.requestId !== requestId
        )
          return;
        const parsed = WecomChannelManageResponseSchema.safeParse(response);
        if (!parsed.success) return;
        cleanup();
        if (parsed.data.payload.application && !parsed.data.payload.error)
          onLateApplication?.(parsed.data.payload.application);
      });
      // Match dedicated onboarding: a 10s waiter and one extra minute for a single late receipt.
      const timer = setTimeout(() => stop(), 70_000);
      cleanup = () => {
        stop();
        clearTimeout(timer);
      };
    }
    try {
      const payload = await this.send({
        requestId,
        message,
        responseType: "channel.wecom.manage.response",
        timeout,
      });
      cleanup();
      return WecomManagementSnapshotSchema.parse(payload);
    } catch (error) {
      timedOut = Date.now() - started >= timeout;
      if (!timedOut) cleanup();
      throw error;
    }
  }
}
