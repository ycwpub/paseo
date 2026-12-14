import { expect, test, vi } from "vitest";
import { LarkProtocolClient } from "./user-session/protocol/client.js";
import {
  handleLarkUserCommandIncoming,
  personalCommandEvent,
} from "./lark-user-command-ingress.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";

const source: LarkIncomingMessage = {
  messageId: "123",
  chatId: "456",
  fromId: "self",
  type: 2,
  chatType: 2,
  content: "/c1",
  rootId: "",
  parentId: "",
  threadId: "",
  createTime: Date.now(),
  position: 1,
  cid: "",
  atUserIds: [],
  atMe: false,
  raw: {
    fromType: 1,
    content: JSON.stringify({
      richText: {
        elements: {
          img: {
            tag: 2,
            property: {
              token: "789",
              urls: "https://internal-api-lark-file.feishu.cn/source-image/789",
            },
          },
        },
      },
    }),
  },
};
function client(message = source, response = new Response("image", { status: 200 })) {
  const fetcher = vi.fn(async () => response);
  const protocol = new LarkProtocolClient({
    credentials: {
      userId: "self",
      region: "feishu",
      cookies: { session: "secret" },
      savedAt: 1,
      deviceId: "d",
      appKey: "a",
      csrfToken: "csrf",
      webAppId: "161471",
    },
    fetcher: fetcher as typeof fetch,
  });
  vi.spyOn(protocol, "messagesByIds").mockResolvedValue([message]);
  return { protocol, fetcher };
}
test("real decoded rich-text attachment enters the command without bot keys", () => {
  expect(personalCommandEvent(source).resources).toEqual([
    expect.objectContaining({ type: "image", key: "789" }),
  ]);
});

test.each([
  { rootId: "", parentId: "", threadId: "123", root: null, thread: null },
  { rootId: "10", parentId: "10", threadId: "10", root: "10", thread: "10" },
  { rootId: "", parentId: "", threadId: "10", root: null, thread: "10" },
])("private command admission normalizes only a self-ID pseudo topic: %j", (topic) => {
  expect(personalCommandEvent({ ...source, chatType: 1, ...topic })).toMatchObject({
    rootMessageId: topic.root,
    threadId: topic.thread,
  });
});
test("personal download resolves key from the authenticated source and streams with own cookies", async () => {
  const h = client();
  const stream = await h.protocol.downloadResource({ messageId: "123", key: "789", type: "image" });
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks).toString()).toBe("image");
  expect(h.fetcher).toHaveBeenCalledWith(
    "https://internal-api-lark-file.feishu.cn/source-image/789",
    expect.objectContaining({
      redirect: "manual",
      headers: expect.objectContaining({ cookie: expect.stringContaining("session=secret") }),
    }),
  );
});
test.each(["other", "missing-key", "external-url", "cross-region"])(
  "download rejects %s before any fetch",
  async (drift) => {
    const changed = structuredClone(source);
    if (drift === "other") changed.fromId = "other";
    if (drift === "missing-key") changed.raw.content = "{}";
    if (drift === "external-url")
      changed.raw.content = String(changed.raw.content).replace(
        "internal-api-lark-file.feishu.cn",
        "example.com",
      );
    if (drift === "cross-region")
      changed.raw.content = String(changed.raw.content).replace("feishu.cn", "larksuite.com");
    const h = client(changed);
    await expect(
      h.protocol.downloadResource({ messageId: "123", key: "789", type: "image" }),
    ).rejects.toThrow();
    expect(h.fetcher).not.toHaveBeenCalled();
  },
);
test("personal download does not follow redirects with credentials", async () => {
  const h = client(
    source,
    new Response(null, { status: 302, headers: { location: "https://example.com" } }),
  );
  await expect(
    h.protocol.downloadResource({ messageId: "123", key: "789", type: "image" }),
  ).rejects.toThrow();
  expect(h.fetcher).toHaveBeenCalledOnce();
});
test.each([{}, { fromType: 0 }, { senderChatterType: 2, fromType: 1 }, { fromType: 3 }])(
  "ambiguous/nonhuman slash is consumed with no help reply: %j",
  async (raw) => {
    const execute = vi.fn(async () => {}),
      reply = vi.fn(async () => {});
    expect(
      await handleLarkUserCommandIncoming({
        accountId: "account",
        userId: "self",
        configs: [],
        message: { ...source, content: "/help", raw },
        execute,
        reply,
      }),
    ).toBe(true);
    expect(reply).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  },
);
