import * as lark from "@larksuiteoapi/node-sdk";
import { createServer } from "node:http";
import { once } from "node:events";
import { afterAll, describe, expect, it, vi } from "vitest";
import { LarkSdkTransport } from "./lark-sdk-transport.js";

afterAll(() => console.log(JSON.stringify({ fixtureWorkerPid: process.pid })));

function sdkTransport(create: () => Promise<unknown>) {
  const client = {
    im: { v1: { file: { create } } },
  } as unknown as lark.Client;
  return new LarkSdkTransport(client);
}

function uploadFixture() {
  const state = { received: Buffer.alloc(0), contentType: "", responseClosed: false };
  const server = createServer((request, response) => {
    state.contentType = String(request.headers["content-type"]);
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      state.received = Buffer.concat(chunks);
    });
    response.on("close", () => {
      state.responseClosed = true;
    });
  });
  return { server, state };
}

describe("LarkSdkTransport.uploadFile", () => {
  it.each(["create", "content", "patch", "finalize"] as const)(
    "forwards %s cancellation through the formal SDK request",
    async (phase) => {
      const controller = new AbortController();
      const request = vi.fn(async () => ({ code: 0, data: { card_id: "card" } }));
      const transport = new LarkSdkTransport({ request } as unknown as lark.Client);
      if (phase === "create") await transport.create({}, controller.signal);
      if (phase === "content")
        await transport.content("card", "text", 1, "fixed", controller.signal);
      if (phase === "patch") await transport.patch("message", {}, controller.signal);
      if (phase === "finalize")
        await transport.finalize("card", 1, "fixed", "text", controller.signal);
      expect(request).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          signal: controller.signal,
          timeout: 60_000,
        }),
      );
    },
  );
  it("serializes multipart and aborts a real SDK HTTP request against an offline loopback fixture", async () => {
    const { server, state } = uploadFixture();
    const controller = new AbortController();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("fixture did not bind");
    const client = new lark.Client({
      appId: "offline-fixture",
      appSecret: "offline-fixture",
      disableTokenCache: true,
      domain: `http://127.0.0.1:${address.port}`,
      logger: { trace() {}, debug() {}, info() {}, warn() {}, error() {} },
      httpInstance: {
        ...lark.defaultHttpInstance,
        request: (input) => lark.defaultHttpInstance.request({ ...input, proxy: false }),
      },
    });
    const task = new LarkSdkTransport(client).uploadFile({
      fileType: "opus",
      fileName: "voice.opus",
      file: Buffer.from([0, 1, 2, 3]),
      signal: controller.signal,
    });
    const settled = task.then(
      () => "resolved",
      () => "rejected",
    );
    try {
      await vi.waitFor(() => expect(state.received.length).toBeGreaterThan(0));
      expect(state.contentType).toMatch(/^multipart\/form-data; boundary=/);
      expect(state.received.includes(Buffer.from('name="file_type"'))).toBe(true);
      expect(state.received.includes(Buffer.from('name="file"'))).toBe(true);
      expect(state.received.includes(Buffer.from([0, 1, 2, 3]))).toBe(true);
      controller.abort();
      expect(await settled).toBe("rejected");
      await vi.waitFor(() => expect(state.responseClosed).toBe(true));
    } finally {
      controller.abort();
      server.closeAllConnections();
      const closed = once(server, "close");
      server.close();
      await closed;
      console.log(
        JSON.stringify({
          fixture: "sdk-loopback",
          serverListening: server.listening,
          responseClosed: state.responseClosed,
        }),
      );
      expect(server.listening).toBe(false);
    }
  });

  it("uses the actual SDK request path to forward upload cancellation and a bounded timeout", async () => {
    const request = vi.fn(async () => ({ code: 0, data: { file_key: "fk-cancel" } }));
    const create = vi.fn();
    const client = { request, im: { v1: { file: { create } } } } as unknown as lark.Client;
    const controller = new AbortController();
    expect(
      await new LarkSdkTransport(client).uploadFile({
        fileType: "opus",
        fileName: "voice.opus",
        file: Buffer.from("audio"),
        signal: controller.signal,
      }),
    ).toBe("fk-cancel");
    expect(create).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "POST",
        url: "/open-apis/im/v1/files",
        signal: controller.signal,
        timeout: 60000,
        headers: { "Content-Type": "multipart/form-data" },
        data: { file_type: "opus", file_name: "voice.opus", file: Buffer.from("audio") },
      }),
    );
  });

  it("passes the same abort signal to message send without a late retry", async () => {
    const controller = new AbortController();
    const request = vi.fn(async () => {
      controller.abort();
      throw new Error("abort");
    });
    const transport = new LarkSdkTransport({ request } as unknown as lark.Client);
    await expect(
      transport.send({
        chatId: "chat",
        uuid: "fixed",
        msgType: "audio",
        content: "{}",
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ signal: controller.signal, timeout: 60000 }),
    );
  });
  it("returns file_key from the SDK im.v1.file.create helper", async () => {
    const create = vi.fn(async () => ({ file_key: "fk-1" }));
    const input = {
      fileType: "opus" as const,
      fileName: "voice.opus",
      file: Buffer.from("audio"),
    };
    const fileKey = await sdkTransport(create).uploadFile(input);
    expect(fileKey).toBe("fk-1");
    expect(create).toHaveBeenCalledExactlyOnceWith({
      data: { file_type: "opus", file_name: "voice.opus", file: Buffer.from("audio") },
    });
  });

  it("forwards a duration when present", async () => {
    const create = vi.fn(async () => ({ file_key: "fk-2" }));
    await sdkTransport(create).uploadFile({
      fileType: "opus",
      fileName: "voice.opus",
      file: Buffer.from("audio"),
      duration: 1200,
    });
    expect(create).toHaveBeenCalledExactlyOnceWith({
      data: {
        file_type: "opus",
        file_name: "voice.opus",
        duration: 1200,
        file: Buffer.from("audio"),
      },
    });
  });

  it("throws when the SDK returns a null result", async () => {
    await expect(
      sdkTransport(async () => null).uploadFile({
        fileType: "stream",
        fileName: "voice.wav",
        file: Buffer.from("audio"),
      }),
    ).rejects.toThrow("missing file_key");
  });

  it("throws when the SDK omits file_key", async () => {
    await expect(
      sdkTransport(async () => ({})).uploadFile({
        fileType: "stream",
        fileName: "voice.wav",
        file: Buffer.from("audio"),
      }),
    ).rejects.toThrow("missing file_key");
  });
});
