import * as lark from "@larksuiteoapi/node-sdk";
import { expect, test, vi } from "vitest";
import { LarkSdkTransport } from "./lark-sdk-transport.js";

test.each([undefined, false, true])(
  "draft reply preserves explicit thread flag %s without changing legacy default",
  async (inThread) => {
    const client = new lark.Client({ appId: "isolated", appSecret: "unused" });
    const request = vi
      .spyOn(client, "request")
      .mockResolvedValue({ code: 0, data: { message_id: "om_reply" } });
    try {
      await new LarkSdkTransport(client).send({
        chatId: "oc_target",
        replyMessageId: "om_source",
        inThread,
        msgType: "text",
        content: JSON.stringify({ text: "Draft" }),
        uuid: "stable",
      });
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "/open-apis/im/v1/messages/om_source/reply",
          data: expect.objectContaining({ reply_in_thread: inThread ?? true, uuid: "stable" }),
        }),
      );
    } finally {
      request.mockRestore();
    }
  },
);
