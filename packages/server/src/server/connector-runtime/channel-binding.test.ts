import { createServer } from "node:http";
import { expect, test } from "vitest";
import {
  createConnectorChannelBinding,
  type OriginalChannelTransport,
} from "./channel.js";

test("binding routes thread, approval and file capabilities through the original Lark/WeCom transport", async () => {
  let allowed = true;
  const sent: unknown[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url === "/file") return res.end(Buffer.from([0, 1, 255]));
    sent.push(JSON.parse(body));
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        req.url === "/ask" ? { answer: "Approve" } : { status: "sent", messageId: "provider-id" },
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = async (path: string, body: unknown) =>
    (await fetch(base + path, { method: "POST", body: JSON.stringify(body) })).json();
  const transport: OriginalChannelTransport = {
    kind: "lark",
    account: "work-account",
    capabilities: {
      threads: true,
      filesIn: true,
      filesOut: true,
      approvals: "buttons",
      replyOnly: true,
      maxText: 100,
    },
    send: (message) => post("/send", message),
    ask: (message) => post("/ask", message),
    file: async () => ({
      bytes: new Uint8Array(await (await fetch(base + "/file")).arrayBuffer()),
      mediaType: "application/octet-stream",
    }),
  };
  const binding = createConnectorChannelBinding({
    context: { ownerId: "owner", scopeId: "scope" },
    authorize: () => allowed,
    factory: { resolve: async () => transport },
  });
  try {
    const channel = await binding.channelFor("lark", "work-account");
    const message = {
      id: "op",
      chatId: "chat",
      threadId: "thread",
      replyTo: "original",
      text: "Reply",
      files: [{ ref: "source-ref", name: "proof", mediaType: "text/plain", size: 3 }],
    };
    expect(await channel.send(message)).toEqual({ status: "sent", messageId: "provider-id" });
    expect(
      await channel.ask({
        id: "approval",
        chatId: "chat",
        threadId: "thread",
        replyTo: "original",
        text: "Confirm",
        options: ["Approve", "Deny"],
      }),
    ).toEqual({ answer: "Approve" });
    expect(await channel.file("source-ref")).toMatchObject({ bytes: new Uint8Array([0, 1, 255]) });
    expect(sent).toEqual([
      message,
      {
        id: "approval",
        chatId: "chat",
        threadId: "thread",
        replyTo: "original",
        text: "Confirm",
        options: ["Approve", "Deny"],
      },
    ]);
    await expect(channel.send({ ...message, replyTo: undefined })).rejects.toThrow(/reply/);
    allowed = false;
    await expect(channel.send(message)).rejects.toThrow(/revoked/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("binding refuses anything but the original Lark/WeCom transports and never mints a second one", async () => {
  const transport: OriginalChannelTransport = {
    kind: "lark",
    account: "work-account",
    capabilities: {
      threads: false,
      filesIn: false,
      filesOut: false,
      approvals: "none",
      replyOnly: false,
      maxText: 10,
    },
    send: async () => {
      throw new Error("must not be used");
    },
  };
  const binding = createConnectorChannelBinding({
    context: { ownerId: "owner", scopeId: "scope" },
    authorize: () => true,
    factory: { resolve: async ({ kind, account }) => ({ ...transport, kind, account }) },
  });
  await expect(binding.channelFor("telegram", "chat")).rejects.toThrow(/Lark\/WeCom/);
  await expect(binding.channelFor("lark", "")).rejects.toThrow(/account/);
  const mismatch = createConnectorChannelBinding({
    context: { ownerId: "owner", scopeId: "scope" },
    authorize: () => true,
    factory: {
      resolve: async () => ({ ...transport, kind: "telegram" as never, account: "other" }),
    },
  });
  await expect(mismatch.channelFor("lark", "work-account")).rejects.toThrow(/non-original/);
});
