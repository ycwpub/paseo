import { createServer } from "node:http";
import { expect, test } from "vitest";
import { createConnectorChannel, type ChannelTransport } from "./channel.js";

test("Channel transports thread approvals/files and preserves unknown delivery instead of claiming success", async () => {
  let allowed = true,
    unknown = false;
  const sent: unknown[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url === "/file") return res.end(Buffer.from([0, 1, 255]));
    sent.push(JSON.parse(body));
    res.setHeader("content-type", "application/json");
    let result: unknown = { status: "sent", messageId: "provider-id" };
    if (unknown) result = { status: "unknown" };
    if (req.url === "/ask") result = { answer: "Approve" };
    res.end(JSON.stringify(result));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = async (path: string, body: unknown) =>
    (await fetch(base + path, { method: "POST", body: JSON.stringify(body) })).json();
  const transport: ChannelTransport = {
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
  const channel = createConnectorChannel({
    transport,
    context: { ownerId: "owner", scopeId: "scope" },
    authorize: () => allowed,
  });
  const message = {
    id: "op",
    chatId: "chat",
    threadId: "thread",
    replyTo: "original",
    text: "Reply",
    files: [{ ref: "source-ref", name: "proof", mediaType: "text/plain", size: 3 }],
  };
  try {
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
    unknown = true;
    expect(await channel.send(message)).toEqual({ status: "unknown" });
    await expect(channel.send({ ...message, replyTo: undefined })).rejects.toThrow(/reply/);
    await expect(
      channel.ask({ id: "approval", chatId: "chat", text: "Confirm", options: ["Approve"] }),
    ).rejects.toThrow(/reply/);
    allowed = false;
    await expect(channel.send(message)).rejects.toThrow(/revoked/);
    const invalid = createConnectorChannel({
      transport: { ...transport, send: async () => ({ status: "sent" }) },
      context: { ownerId: "owner", scopeId: "scope" },
      authorize: () => true,
    });
    await expect(invalid.send(message)).rejects.toThrow();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Channel capabilities reject unsupported threads, files, approvals and missing declared ports", async () => {
  const caps = {
    threads: false,
    filesIn: false,
    filesOut: false,
    approvals: "none" as const,
    replyOnly: false,
    maxText: 2,
  };
  const transport: ChannelTransport = {
    capabilities: caps,
    send: async () => {
      throw new Error("Unsupported operation reached transport");
    },
  };
  const options = {
    transport,
    context: { ownerId: "owner", scopeId: "scope" },
    authorize: () => true,
  };
  const channel = createConnectorChannel(options);
  await expect(
    channel.send({ id: "op", chatId: "chat", threadId: "thread", text: "hi" }),
  ).rejects.toThrow(/threads unsupported/);
  await expect(channel.send({ id: "op", chatId: "chat", text: "long" })).rejects.toThrow(/budget/);
  await expect(
    channel.send({
      id: "op",
      chatId: "chat",
      text: "hi",
      files: [{ ref: "r", name: "n", mediaType: "text/plain", size: 1 }],
    }),
  ).rejects.toThrow(/files unsupported/);
  await expect(channel.file("ref")).rejects.toThrow(/files unsupported/);
  await expect(
    channel.ask({ id: "op", chatId: "chat", text: "hi", options: ["yes"] }),
  ).rejects.toThrow(/approvals unsupported/);
  expect(() =>
    createConnectorChannel({
      ...options,
      transport: { ...transport, capabilities: { ...caps, filesIn: true } },
    }),
  ).toThrow(/without reader/);
  expect(() =>
    createConnectorChannel({
      ...options,
      transport: { ...transport, capabilities: { ...caps, approvals: "buttons" } },
    }),
  ).toThrow(/without transport/);
});
