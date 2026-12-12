import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import protobuf from "protobufjs";
import { expect, it } from "vitest";
import { LarkProtocolClient, type LarkProtocolClientHandlers } from "./protocol/client.js";
import { decodePacket, encodePacket, type LarkIncomingMessage } from "./protocol/proto.js";
import { LarkUserRuntime } from "./runtime.js";
import { LarkUserStore } from "./store.js";

const schema = protobuf.parse(
  readFileSync(new URL("./protocol/lark.proto", import.meta.url), "utf8"),
).root;
const encode = (name: string, object: Record<string, unknown>) => {
  const type = schema.lookupType(`lark.${name}`);
  return Buffer.from(type.encode(type.fromObject(object)).finish());
};
const decode = (name: string, payload: Buffer) => {
  const type = schema.lookupType(`lark.${name}`);
  return type.toObject(type.decode(payload), { longs: String });
};
interface ReplyCase {
  name: string;
  chatMode: number;
  rootId: string;
  threadId: string;
  replyMode: "direct" | "quote" | "thread";
  replyInTopic?: boolean;
  sendMode: "auto" | "review";
  expectedRoot: string;
  expectedThread: boolean;
}
const cases: ReplyCase[] = [
  {
    name: "默认话题标记不覆盖主消息直接回复",
    chatMode: 1,
    rootId: "5",
    threadId: "11",
    replyMode: "direct",
    replyInTopic: true,
    sendMode: "auto",
    expectedRoot: "",
    expectedThread: false,
  },
  {
    name: "普通群自动回复留在原话题",
    chatMode: 1,
    rootId: "5",
    threadId: "7",
    replyMode: "direct",
    sendMode: "auto",
    expectedRoot: "5",
    expectedThread: true,
  },
  {
    name: "审核且选择引用仍留在原话题",
    chatMode: 1,
    rootId: "5",
    threadId: "7",
    replyMode: "quote",
    sendMode: "review",
    expectedRoot: "5",
    expectedThread: true,
  },
  {
    name: "缺少 root 时沿用 thread 根",
    chatMode: 1,
    rootId: "",
    threadId: "7",
    replyMode: "direct",
    sendMode: "auto",
    expectedRoot: "7",
    expectedThread: true,
  },
  {
    name: "话题群沿用话题群发送语义",
    chatMode: 2,
    rootId: "5",
    threadId: "7",
    replyMode: "quote",
    sendMode: "auto",
    expectedRoot: "5",
    expectedThread: false,
  },
  {
    name: "话题群根消息也回复原话题",
    chatMode: 2,
    rootId: "",
    threadId: "11",
    replyMode: "direct",
    sendMode: "auto",
    expectedRoot: "11",
    expectedThread: false,
  },
  {
    name: "话题群模式三保留原根",
    chatMode: 3,
    rootId: "5",
    threadId: "7",
    replyMode: "direct",
    sendMode: "review",
    expectedRoot: "5",
    expectedThread: false,
  },
  {
    name: "普通主消息保持直接发送",
    chatMode: 1,
    rootId: "",
    threadId: "11",
    replyMode: "direct",
    sendMode: "auto",
    expectedRoot: "",
    expectedThread: false,
  },
  {
    name: "普通主消息保持引用发送",
    chatMode: 1,
    rootId: "",
    threadId: "",
    replyMode: "quote",
    sendMode: "review",
    expectedRoot: "11",
    expectedThread: false,
  },
  {
    name: "带 root 的主群引用不误判成话题",
    chatMode: 1,
    rootId: "5",
    threadId: "11",
    replyMode: "direct",
    sendMode: "auto",
    expectedRoot: "",
    expectedThread: false,
  },
  {
    name: "显式新话题使用当前主消息",
    chatMode: 1,
    rootId: "",
    threadId: "",
    replyMode: "thread",
    sendMode: "auto",
    expectedRoot: "11",
    expectedThread: true,
  },
];
function gateway(chatMode: number, sent: Record<string, unknown>[]) {
  return createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const packet = decodePacket(Buffer.concat(chunks));
      let payload: Buffer;
      if (packet.cmd === 64) {
        payload = encode("chats.PullChatsByIdsResponse", {
          chats: { "10": { id: "10", name: "验证群", type: 2, chatMode } },
        });
      } else if (packet.cmd === 46) {
        payload = encode("chatters.PullChattersByIdsResponse", {});
      } else if (packet.cmd === 5) {
        sent.push(decode("messages.PutMessageRequest", packet.payload!));
        payload = encode("messages.PutMessageResponse", { message: { id: "999" } });
      } else {
        response.writeHead(400).end();
        return;
      }
      response.writeHead(200).end(encodePacket({ cmd: packet.cmd, payloadType: 1, payload }));
    });
  });
}
it.each(cases)("$name（真实 HTTP/Protobuf 与持久化）", async (scenario) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "personal-topic-target-"));
  const sent: Record<string, unknown>[] = [];
  const server = gateway(scenario.chatMode, sent);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const credentials = {
    region: "feishu" as const,
    userId: "1",
    cookies: { session: "loopback" },
    savedAt: 1,
    appKey: "key",
    csrfToken: "csrf",
    deviceId: "d",
    webAppId: "1",
  };
  const store = new LarkUserStore(home);
  await store.initialize();
  const account = await store.connect({ account: { userId: "1", name: "本人" }, credentials });
  await store.saveMode({
    identityType: "user",
    accountId: account.id,
    name: "原话题回复",
    enabled: true,
    listenScope: "group",
    replyMode: scenario.replyMode,
    replyInTopic: scenario.replyInTopic ?? false,
    sendMode: scenario.sendMode,
    contextMessages: 0,
    target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
  });
  let handlers!: LarkProtocolClientHandlers;
  const client = new LarkProtocolClient({
    credentials,
    fetcher: (_url, init) => fetch(`http://127.0.0.1:${port}`, init),
  });
  const runtime = new LarkUserRuntime({
    store,
    createClient: () => ({
      start: (h) => {
        handlers = h;
      },
      stop: () => {},
      reconnect: () => {},
      lookup: client.lookup.bind(client),
      sendText: client.sendText.bind(client),
    }),
    run: async () => ({ agentId: "isolated-agent", text: "仅本地 HTTP 验证" }),
  });
  try {
    await runtime.start();
    const source: LarkIncomingMessage = {
      messageId: "11",
      chatId: "10",
      fromId: "2",
      type: 4,
      chatType: 2,
      content: "/ai 1+1",
      createTime: Date.now(),
      position: 1,
      cid: "",
      atUserIds: [],
      atMe: false,
      rootId: scenario.rootId,
      threadId: scenario.threadId,
      parentId: "",
      raw: {},
    };
    expect(await handlers.onMessage(source)).toBe(true);
    await runtime.drain();
    if (scenario.sendMode === "review") {
      expect(sent).toHaveLength(0);
      await runtime.review(store.tasks()[0]!.id, "send");
    }
    expect(sent).toHaveLength(1);
    expect(sent[0]?.chatId).toBe("10");
    expect(sent[0]?.rootId ?? "").toBe(scenario.expectedRoot);
    expect(sent[0]?.parentId ?? "").toBe(scenario.expectedRoot);
    expect(sent[0]?.isReplyInThread ?? false).toBe(scenario.expectedThread);
    expect(await handlers.onMessage(source, { backfill: true })).toBe(false);
    await runtime.drain();
    expect(sent).toHaveLength(1);
    const reopened = new LarkUserStore(home);
    await reopened.initialize();
    expect(reopened.tasks()).toHaveLength(1);
    expect(reopened.tasks()[0]).toMatchObject({
      status: "sent",
      message: { rootId: scenario.rootId, threadId: scenario.threadId },
      delivery: { messageId: "999" },
    });
  } finally {
    await runtime.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
});
